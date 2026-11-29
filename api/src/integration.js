import { createHash, randomBytes, randomUUID } from 'node:crypto';

// Integração: um programa de confiança do dono (o assistente Jota) lê as contas a pagar
// sem login de pessoa, usando uma chave criada nas Configurações do site.
//
// Por padrão a chave só dá LEITURA. O dono pode ligar, chave a chave, a permissão de
// lançar e alterar despesas e rendas (nada além disso: investimentos, saldo inicial,
// limites e fechamento de mês ficam de fora). A chave é longa e aleatória (256 bits) e
// o banco guarda apenas o SHA-256 dela: quem olhar o banco não consegue reconstruir a chave.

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

/** Hoje ("AAAA-MM-DD") no horário de Brasília. */
export function today(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).slice(0, 10);
}

/** Nomes das categorias (cópia de web/src/model/categorias.ts: ao mudar lá, mude aqui). */
const CATEGORIAS = {
  moradia: 'Moradia',
  contas: 'Contas da casa',
  mercado: 'Mercado',
  alimentacao: 'Restaurantes e delivery',
  transporte: 'Transporte',
  saude: 'Saúde',
  educacao: 'Educação',
  trabalho: 'Ferramentas de trabalho',
  assinaturas: 'Assinaturas',
  lazer: 'Lazer e viagens',
  compras: 'Compras',
  cuidados: 'Cuidados pessoais',
  pets: 'Pets',
  impostos: 'Impostos e taxas',
  dividas: 'Dívidas e empréstimos',
  outros: 'Outros',
};

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const objects = (v) => (Array.isArray(v) ? v.filter(isObject) : []);
const byDay = (a, b) => (a ?? 99) - (b ?? 99);
const dateInMonth = (dia, key) => (dia === null ? null : `${key}-${String(Math.min(dia, daysInMonth(key))).padStart(2, '0')}`);

/**
 * Situação vista de hoje (mesma regra de situacao() em web/src/model/calc.ts):
 * "pago" (ou recebida), "agendado", "atrasado", "hoje" ou "pendente".
 */
function situacao({ feito, agendado, dia }, key, hoje) {
  if (feito) return 'pago';
  if (agendado) return 'agendado';
  const atual = hoje.slice(0, 7);
  if (key < atual) return 'atrasado';
  if (key > atual || dia === null) return 'pendente';
  const data = dateInMonth(dia, key);
  return data < hoje ? 'atrasado' : data === hoje ? 'hoje' : 'pendente';
}

/** Uma despesa no formato de `despesas[]`: a conta, mais o tipo e a situação. */
function despesa(raw, key, hoje) {
  const c = conta(raw, key);
  return { ...c, tipo: raw.tipo === 'esporadico' ? 'esporadico' : 'fixo', situacao: situacao({ feito: c.paga, agendado: c.agendada, dia: c.diaVencimento }, key, hoje) };
}

function renda(raw, key, hoje) {
  const valorPrevisto = Math.max(0, num(raw.planejado));
  const realizado = Math.max(0, num(raw.realizado));
  const recebida = typeof raw.recebido === 'boolean' ? raw.recebido : realizado > 0;
  const diaRecebimento = day(raw.data);
  return {
    id: typeof raw.id === 'string' ? raw.id : String(raw.id ?? ''),
    nome: typeof raw.nome === 'string' && raw.nome ? raw.nome : 'Sem nome',
    valorPrevisto: cents(valorPrevisto),
    valorRecebido: cents(recebida ? (realizado > 0 ? realizado : valorPrevisto) : 0),
    recebida,
    diaRecebimento,
    data: dateInMonth(diaRecebimento, key),
    situacao: situacao({ feito: recebida, agendado: false, dia: diaRecebimento }, key, hoje),
  };
}

/** Aporte que sai do dinheiro do mês? (mesmas regras de aporte() no migrate.ts, inclusive dados antigos) */
function aporteDaConta(raw) {
  const valor = Math.max(0, num(raw.valor));
  if (raw.origem === 'conta' || raw.origem === 'externo') return { valor, conta: raw.origem === 'conta', feito: raw.status !== 'previsto' };
  const previsto = raw.previsto === true;
  if (raw.impacto === 'realizado' || raw.impacto === 'confirmado') return { valor, conta: true, feito: !previsto };
  if (raw.impacto === 'planejado') return { valor, conta: true, feito: false };
  return { valor, conta: previsto, feito: !previsto };
}

/** Limites por categoria que valem no mês: os dele ou os do mês anterior mais recente que tenha. */
function limitesDoMes(data, key) {
  const tem = (k) => isObject(data[k]) && isObject(data[k].orcamentos);
  const de = tem(key) ? key : Object.keys(data).filter((k) => isMonthKey(k) && k < key && tem(k)).sort().pop();
  const limites = new Map();
  if (de) for (const [id, valor] of Object.entries(data[de].orcamentos)) if (id in CATEGORIAS && num(valor) > 0) limites.set(id, num(valor));
  return limites;
}

/**
 * O mês inteiro para a integração: resumo (as mesmas contas da Visão geral), despesas,
 * rendas e gastos por categoria com os limites. Os aportes de investimento que saem da
 * conta entram no resumo, mas nenhum dado de investimento é devolvido.
 */
export function mesCompleto(data, key, now = new Date()) {
  const estado = isObject(data) ? data : {};
  const month = isObject(estado[key]) ? estado[key] : null;
  const hoje = today(now);
  const sum = (items, value) => items.reduce((total, item) => total + value(item), 0);

  const despesas = objects(month?.despesas)
    .map((raw) => despesa(raw, key, hoje))
    .sort((a, b) => byDay(a.diaVencimento, b.diaVencimento));
  const rendas = objects(month?.rendas)
    .map((raw) => renda(raw, key, hoje))
    .sort((a, b) => byDay(a.diaRecebimento, b.diaRecebimento));
  const aportes = objects(month?.investimentos)
    .flatMap((inv) => objects(inv.aportes))
    .map(aporteDaConta)
    .filter((a) => a.conta);

  const peso = (d) => (d.paga ? d.valorPago : d.valorPrevisto);
  const saldoInicial = num(month?.saldoInicial);
  const rendaPrevista = sum(rendas, (r) => (r.recebida ? r.valorRecebido : r.valorPrevisto));
  const rendaRecebida = sum(rendas, (r) => r.valorRecebido);
  const despesaPrevista = sum(despesas, peso);
  const despesaPaga = sum(despesas, (d) => d.valorPago);
  const agendado = sum(despesas, (d) => (d.agendada ? d.valorPrevisto : 0));
  const aportesConta = sum(aportes, (a) => a.valor);
  const aportesFeitos = sum(aportes, (a) => (a.feito ? a.valor : 0));

  // Gastos por categoria (categoria desconhecida ou vazia = "Sem categoria"), com os limites do mês.
  const gastos = new Map();
  for (const d of despesas) {
    const id = d.categoria !== null && d.categoria in CATEGORIAS ? d.categoria : null;
    gastos.set(id, (gastos.get(id) ?? 0) + peso(d));
  }
  const limites = month ? limitesDoMes(estado, key) : new Map();
  for (const id of limites.keys()) if (!gastos.has(id)) gastos.set(id, 0);
  const categorias = [...gastos]
    .filter(([id, total]) => total > 0 || limites.has(id))
    .map(([id, total]) => {
      const limite = limites.get(id) ?? null;
      return { id, nome: id === null ? 'Sem categoria' : CATEGORIAS[id], total: cents(total), limite: limite === null ? null : cents(limite), usado: limite === null ? null : Math.round((total / limite) * 10000) / 10000 };
    })
    .sort((a, b) => b.total - a.total);

  return {
    preparado: month !== null,
    resumo: {
      saldoInicial: cents(saldoInicial),
      naConta: cents(saldoInicial + rendaRecebida - despesaPaga - agendado - aportesFeitos),
      sobraPrevista: cents(saldoInicial + rendaPrevista - despesaPrevista - aportesConta),
      economia: rendaPrevista > 0 ? Math.round(((rendaPrevista - despesaPrevista) / rendaPrevista) * 10000) / 10000 : null,
      rendaPrevista: cents(rendaPrevista),
      rendaRecebida: cents(rendaRecebida),
      aReceber: cents(rendaPrevista - rendaRecebida),
      despesaPrevista: cents(despesaPrevista),
      despesaPaga: cents(despesaPaga),
      agendado: cents(agendado),
      aPagar: cents(despesaPrevista - despesaPaga - agendado),
    },
    despesas,
    rendas,
    categorias,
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

// ─── Escrita (só com a permissão ligada na chave) ───────────────

/** Erro com resposta pronta para o programa que chamou (400, 404…). */
export class IntegrationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** As categorias que uma despesa pode ter. */
export function listaCategorias() {
  return Object.entries(CATEGORIAS).map(([id, nome]) => ({ id, nome }));
}

const MAX_VALOR = 999_999_999;
const MAX_NOME = 200;
const ITEM_ID = /^[\w-]{1,64}$/;
const bad = (message) => new IntegrationError(400, message);

const valida = {
  nome(v) {
    if (typeof v !== 'string' || !v.trim()) throw bad('"nome": informe um texto.');
    if (v.trim().length > MAX_NOME) throw bad(`"nome": no máximo ${MAX_NOME} letras.`);
    return v.trim();
  },
  valor: (campo) => (v) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_VALOR) throw bad(`"${campo}": informe um número em reais, de 0 a ${MAX_VALOR}.`);
    return cents(v);
  },
  dia: (campo) => (v) => {
    if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= 31)) throw bad(`"${campo}": informe um dia de 1 a 31, ou null.`);
    return v;
  },
  sim: (campo) => (v) => {
    if (typeof v !== 'boolean') throw bad(`"${campo}": use true ou false.`);
    return v;
  },
  forma(v) {
    if (v !== null && !FORMAS.includes(v)) throw bad('"formaPagamento": use "boleto", "cartao", "pix" ou null.');
    return v;
  },
  categoria(v) {
    if (v !== null && !(typeof v === 'string' && Object.hasOwn(CATEGORIAS, v))) throw bad('"categoria": use um id de GET /integracao/categorias, ou null.');
    return v;
  },
  tipo(v) {
    if (v !== 'fixo' && v !== 'esporadico') throw bad('"tipo": use "fixo" ou "esporadico".');
    return v;
  },
};

const CAMPOS = {
  despesa: {
    nome: valida.nome,
    valorPrevisto: valida.valor('valorPrevisto'),
    diaVencimento: valida.dia('diaVencimento'),
    formaPagamento: valida.forma,
    categoria: valida.categoria,
    tipo: valida.tipo,
    paga: valida.sim('paga'),
    valorPago: valida.valor('valorPago'),
    agendada: valida.sim('agendada'),
  },
  renda: {
    nome: valida.nome,
    valorPrevisto: valida.valor('valorPrevisto'),
    diaRecebimento: valida.dia('diaRecebimento'),
    recebida: valida.sim('recebida'),
    valorRecebido: valida.valor('valorRecebido'),
  },
};

/** Confere os campos recebidos (campo desconhecido é erro, para um engano de digitação não passar em branco). */
function campos(kind, body, criar) {
  const out = {};
  for (const [campo, valor] of Object.entries(body)) {
    if (!Object.hasOwn(CAMPOS[kind], campo)) throw bad(`Campo desconhecido: "${campo.slice(0, 40)}".`);
    out[campo] = CAMPOS[kind][campo](valor);
  }
  if (criar) {
    if (out.nome === undefined) throw bad('"nome" é obrigatório.');
    if (out.valorPrevisto === undefined) throw bad('"valorPrevisto" é obrigatório.');
  } else if (!Object.keys(out).length) {
    throw bad('Nada para alterar: mande ao menos um campo.');
  }
  return out;
}

/** Valor pago/recebido depois da mudança: 0 se não foi feito; o informado; senão o que já estava; senão o previsto. */
function valorFeito(feito, informado, antes, previsto) {
  if (!feito) return 0;
  if (informado !== undefined) return informado > 0 ? informado : previsto;
  return antes > 0 ? antes : previsto;
}

/** Grava em `raw` (o objeto guardado, no formato do site) a despesa `atual` com as mudanças `p`. */
function gravarDespesa(raw, atual, p) {
  const valorPrevisto = p.valorPrevisto ?? atual.valorPrevisto;
  const paga = p.paga ?? atual.paga;
  if (p.valorPago !== undefined && !paga) throw bad('"valorPago" só vale para despesa paga: mande também "paga": true.');
  if (p.agendada === true && paga) throw bad('"agendada" não combina com despesa paga.');
  const tipo = p.tipo ?? atual.tipo;
  let forma = p.formaPagamento !== undefined ? p.formaPagamento : atual.formaPagamento;
  // No site, despesa fixa sempre tem forma de pagamento: sem ela, vale boleto.
  if (tipo === 'fixo' && forma === null) forma = 'boleto';
  raw.nome = p.nome ?? atual.nome;
  raw.planejado = valorPrevisto;
  raw.realizado = valorFeito(paga, p.valorPago, atual.paga ? atual.valorPago : 0, valorPrevisto);
  raw.pago = paga;
  raw.tipo = tipo;
  raw.subtipo = forma;
  raw.data = p.diaVencimento !== undefined ? p.diaVencimento : atual.diaVencimento;
  raw.autoReplicar = raw.autoReplicar === true;
  raw.agendado = paga ? false : (p.agendada ?? atual.agendada);
  raw.categoria = p.categoria !== undefined ? p.categoria : atual.categoria;
}

function gravarRenda(raw, atual, p) {
  const valorPrevisto = p.valorPrevisto ?? atual.valorPrevisto;
  const recebida = p.recebida ?? atual.recebida;
  if (p.valorRecebido !== undefined && !recebida) throw bad('"valorRecebido" só vale para renda recebida: mande também "recebida": true.');
  raw.nome = p.nome ?? atual.nome;
  raw.planejado = valorPrevisto;
  raw.realizado = valorFeito(recebida, p.valorRecebido, atual.recebida ? atual.valorRecebido : 0, valorPrevisto);
  raw.recebido = recebida;
  raw.data = p.diaRecebimento !== undefined ? p.diaRecebimento : atual.diaRecebimento;
  raw.autoReplicar = raw.autoReplicar === true;
}

const TIPOS = {
  despesa: { lista: 'despesas', ver: despesa, gravar: gravarDespesa, nome: 'Despesa' },
  renda: { lista: 'rendas', ver: renda, gravar: gravarRenda, nome: 'Renda' },
};
const NOVA = {
  despesa: { valorPrevisto: 0, paga: false, valorPago: 0, agendada: false, tipo: 'esporadico', formaPagamento: null, diaVencimento: null, categoria: null },
  renda: { valorPrevisto: 0, recebida: false, valorRecebido: 0, diaRecebimento: null },
};

/** Um mês sem nada (e sem saldo) não precisa ser guardado (igual a isEmptyMonth() do site). */
function mesVazio(m) {
  return !num(m.saldoInicial) && !objects(m.despesas).length && !objects(m.rendas).length && !objects(m.investimentos).length && m.fechado !== true && m.orcamentos === undefined;
}

/**
 * Aplica em `data` (os dados da conta) uma escrita da integração e devolve
 * `{ data, result }`, com `result` pronto para responder. Só mexe em UMA despesa ou
 * renda do mês; nada mais é tocado. Lança IntegrationError (400/404) sem alterar nada.
 *
 * @param {{ kind: 'despesa' | 'renda', action: 'criar' | 'alterar' | 'apagar', mes: string, id?: string, body?: object, newId?: () => string }} op
 */
export function escrever(data, op, now = new Date()) {
  const estado = isObject(data) ? data : {};
  const { kind, action, mes } = op;
  const tipo = TIPOS[kind];
  const hoje = today(now);

  if (action === 'criar') {
    const p = campos(kind, op.body ?? {}, true);
    // Mês novo nasce com o lançamento, como no site (saldo inicial 0).
    if (!isObject(estado[mes])) estado[mes] = { saldoInicial: 0, despesas: [], rendas: [], investimentos: [] };
    if (!Array.isArray(estado[mes][tipo.lista])) estado[mes][tipo.lista] = [];
    const raw = { id: (op.newId ?? randomUUID)() };
    tipo.gravar(raw, NOVA[kind], p);
    estado[mes][tipo.lista].push(raw);
    return { data: estado, result: { mes, [kind]: tipo.ver(raw, mes, hoje) } };
  }

  const lista = isObject(estado[mes]) && Array.isArray(estado[mes][tipo.lista]) ? estado[mes][tipo.lista] : [];
  const index = ITEM_ID.test(op.id ?? '') ? lista.findIndex((x) => isObject(x) && String(x.id) === op.id) : -1;
  if (index < 0) throw new IntegrationError(404, `${tipo.nome} não encontrada em ${mes}.`);
  const raw = lista[index];
  const antes = tipo.ver(raw, mes, hoje);

  if (action === 'apagar') {
    lista.splice(index, 1);
    if (mesVazio(estado[mes])) delete estado[mes];
    return { data: estado, result: { mes, apagada: antes } };
  }

  tipo.gravar(raw, antes, campos(kind, op.body ?? {}, false));
  return { data: estado, result: { mes, [kind]: tipo.ver(raw, mes, hoje) } };
}
