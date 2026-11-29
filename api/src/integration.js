import { createHash, randomBytes } from 'node:crypto';

// Integração: um programa de confiança do dono (o assistente Jota) lê as contas a pagar
// sem login de pessoa, usando uma chave criada nas Configurações do site.
//
// A chave só dá LEITURA. Ela é longa e aleatória (256 bits) e o banco guarda apenas o
// SHA-256 dela: quem olhar o banco não consegue reconstruir a chave.

const PREFIX = 'fos_';
const KEY_FORMAT = /^fos_[A-Za-z0-9_-]{43}$/;
/** Fuso usado para saber qual é o "mês atual" e o dia de hoje (o servidor roda em UTC). */
const TIME_ZONE = 'America/Sao_Paulo';
const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;
const FORMAS = ['boleto', 'cartao', 'pix'];

export const MAX_KEYS = 10;
export const MAX_KEY_NAME = 60;

/** Cria uma chave nova: `key` é mostrada uma única vez; `hash` é o que vai para o banco. */
export function newIntegrationKey() {
  const key = PREFIX + randomBytes(32).toString('base64url');
  return { key, hash: hashKey(key) };
}

export function hashKey(key) {
  return createHash('sha256').update(key).digest('hex');
}

/** Hash da chave recebida no cabeçalho, ou null se nem tem o formato de uma chave. */
export function hashOfBearer(token) {
  return typeof token === 'string' && KEY_FORMAT.test(token) ? hashKey(token) : null;
}

export const isMonthKey = (value) => typeof value === 'string' && MONTH_KEY.test(value);

/** Mês atual ("AAAA-MM") no horário de Brasília. */
export function currentMonth(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : 0);
const cents = (v) => Math.round(v * 100) / 100;

/** Dia do mês: aceita 15, "15" ou a data antiga "2025-03-15" (igual ao migrate.ts do site). */
function day(v) {
  let n;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && v.includes('-')) n = parseInt(v.split('-')[2] ?? '', 10);
  else if (typeof v === 'string') n = parseInt(v, 10);
  else return null;
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : null;
}

function daysInMonth(key) {
  const [year, month] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Uma despesa guardada → uma conta no formato da integração. Segue as mesmas regras do
 * site (web/src/model/migrate.ts) para dados antigos ou incompletos.
 */
function conta(raw, key) {
  const valorPrevisto = Math.max(0, num(raw.planejado));
  const realizado = Math.max(0, num(raw.realizado));
  const paga = typeof raw.pago === 'boolean' ? raw.pago : realizado > 0;
  let formaPagamento = FORMAS.includes(raw.subtipo) ? raw.subtipo : null;
  if (raw.tipo === 'cartao') formaPagamento = 'cartao';
  else if (!formaPagamento && raw.tipo !== 'esporadico') formaPagamento = 'boleto';
  const diaVencimento = day(raw.data);
  const p = raw.parcela;
  const parcela =
    p && typeof p === 'object' && Number.isInteger(p.n) && Number.isInteger(p.de) && p.n >= 1 && p.de >= 2 && p.n <= p.de
      ? { numero: p.n, total: p.de, grupo: typeof p.grupo === 'string' ? p.grupo : null }
      : null;
  return {
    id: typeof raw.id === 'string' ? raw.id : String(raw.id ?? ''),
    nome: typeof raw.nome === 'string' && raw.nome ? raw.nome : 'Sem nome',
    valorPrevisto: cents(valorPrevisto),
    valorPago: cents(paga ? (realizado > 0 ? realizado : valorPrevisto) : 0),
    paga,
    agendada: !paga && raw.agendado === true,
    diaVencimento,
    // "Dia 31" num mês de 30 dias vence no último dia do mês (como no site).
    vencimento: diaVencimento === null ? null : `${key}-${String(Math.min(diaVencimento, daysInMonth(key))).padStart(2, '0')}`,
    formaPagamento,
    categoria: typeof raw.categoria === 'string' && raw.categoria ? raw.categoria : null,
    parcela,
  };
}

/** Contas a pagar de um mês e os totais, com as mesmas contas da Visão geral do site. */
export function contasDoMes(data, key) {
  const month = data && typeof data === 'object' ? data[key] : null;
  const despesas = month && Array.isArray(month.despesas) ? month.despesas.filter((d) => d && typeof d === 'object') : [];
  const contas = despesas.map((d) => conta(d, key));
  // Por dia de vencimento; as sem dia ficam no fim.
  contas.sort((a, b) => (a.diaVencimento ?? 99) - (b.diaVencimento ?? 99));
  const sum = (value) => contas.reduce((total, c) => total + value(c), 0);
  // "previsto" é quanto as despesas pesam no mês: o valor pago, se já foi paga; senão, o previsto.
  const previsto = sum((c) => (c.paga ? c.valorPago : c.valorPrevisto));
  const pago = sum((c) => c.valorPago);
  const agendado = sum((c) => (c.agendada ? c.valorPrevisto : 0));
  return {
    contas,
    totais: { previsto: cents(previsto), pago: cents(pago), agendado: cents(agendado), faltaPagar: cents(previsto - pago - agendado) },
  };
}
