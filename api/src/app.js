import express from 'express';
import { bearerToken } from './auth.js';
import { contasDoMes, currentMonth, escrever, hashOfBearer, IntegrationError, isMonthKey, listaCategorias, MAX_KEY_NAME, MAX_KEYS, mesCompleto, newIntegrationKey } from './integration.js';
import { invalidState } from './validate.js';

// Rotas da API. Recebe as peças prontas (banco, verificador de login, endereços
// permitidos) para que os testes possam trocar o banco por um na memória.

/**
 * @param {{
 *   store: ReturnType<typeof import('./store.js').memoryStore>,
 *   verify: ((token: string | null) => Promise<string | null>) | null,
 *   origins: string[],
 *   trustProxy?: boolean,
 *   log?: { error: (...args: unknown[]) => void },
 *   now?: () => Date,
 * }} options
 */
export function createApp({ store, verify, origins, trustProxy = false, log = console, now = () => new Date() }) {
  const app = express();
  app.disable('x-powered-by');
  // No Railway a API fica atrás de um proxy: o IP verdadeiro vem em X-Forwarded-For.
  if (trustProxy) app.set('trust proxy', 1);

  // Cabeçalhos de segurança: a API só responde JSON, nunca é aberta como página.
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store',
    });
    next();
  });

  // Integração (o assistente Jota): um programa do dono usa uma chave criada nas
  // Configurações do site. Fica ANTES do CORS de propósito: é para programas, não para
  // páginas. Pedido vindo de um navegador (com "Origin") é recusado e nenhum cabeçalho
  // de CORS é enviado. Toda chave lê; só escreve (lançar e alterar despesas e rendas) a
  // chave em que o dono ligou essa permissão.
  const somenteLeitura = (req) => req.method === 'GET' || req.method === 'HEAD';
  app.use('/integracao', rateLimit({ max: 60, windowMs: 60_000 }));
  app.use('/integracao', async (req, res, next) => {
    if (req.get('origin')) return res.status(403).json({ error: 'A integração não pode ser chamada pelo navegador.' });
    const hash = hashOfBearer(bearerToken(req.get('authorization')));
    const key = hash ? await store.useKey(hash) : null;
    if (!key) return res.status(401).json({ error: 'Chave de integração inválida ou revogada.' });
    if (!somenteLeitura(req) && !key.canWrite) {
      return res.status(403).json({ error: 'Esta chave é só de leitura. Para lançar e alterar, ligue a permissão em Configurações → Integrações no FinanceOS.' });
    }
    req.userId = key.userId;
    next();
  });
  app.use('/integracao', express.json({ limit: '10kb' }));

  // Endereços só de leitura: qualquer outro método responde 405, mesmo com permissão de escrita.
  app.all(['/integracao/contas', '/integracao/mes', '/integracao/categorias'], (req, res, next) => {
    if (somenteLeitura(req)) return next();
    res.set('Allow', 'GET');
    res.status(405).json({ error: 'Este endereço é só de leitura.' });
  });

  app.get('/integracao/contas', async (req, res) => {
    const mes = req.query.mes === undefined ? currentMonth(now()) : req.query.mes;
    if (!isMonthKey(mes)) return res.status(400).json({ error: 'Parâmetro "mes" inválido: use AAAA-MM (ex.: 2026-11).' });
    const row = await store.get(req.userId);
    res.json({ mes, atualizadoEm: row?.updatedAt ?? null, ...contasDoMes(row?.data, mes) });
  });

  // O mês inteiro (resumo, despesas, rendas e categorias com limites), sem dados de investimento.
  app.get('/integracao/mes', async (req, res) => {
    const mes = req.query.mes === undefined ? currentMonth(now()) : req.query.mes;
    if (!isMonthKey(mes)) return res.status(400).json({ error: 'Parâmetro "mes" inválido: use AAAA-MM (ex.: 2026-11).' });
    const row = await store.get(req.userId);
    res.json({ mes, atualizadoEm: row?.updatedAt ?? null, ...mesCompleto(row?.data, mes, now()) });
  });

  app.get('/integracao/categorias', (req, res) => res.json({ categorias: listaCategorias() }));

  // Escrita: uma despesa ou uma renda por pedido, aplicada sobre os dados mais recentes
  // da conta (store.mutate). Nada além de despesas e rendas do mês é tocado.
  const escrita = (kind, action) => async (req, res) => {
    const body = req.body ?? {};
    if (typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ error: 'O corpo deve ser um objeto JSON.' });
    const { mes: mesDoCorpo, ...campos } = body;
    const mes = mesDoCorpo ?? req.query.mes ?? currentMonth(now());
    if (!isMonthKey(mes)) return res.status(400).json({ error: 'Campo "mes" inválido: use AAAA-MM (ex.: 2026-11).' });
    try {
      const saved = await store.mutate(
        req.userId,
        (data) => {
          const next = escrever(data, { kind, action, mes, id: req.params.id, body: campos }, now());
          const problem = invalidState(next.data);
          if (problem) throw new IntegrationError(400, `Não foi possível gravar: ${problem}`);
          return next;
        },
        // Apagar sempre deixa uma cópia em "Versões anteriores".
        action === 'apagar',
      );
      res.status(action === 'criar' ? 201 : 200).json(saved.result);
    } catch (err) {
      if (err instanceof IntegrationError) return res.status(err.status).json({ error: err.message });
      throw err;
    }
  };
  for (const [kind, path] of [['despesa', '/integracao/despesas'], ['renda', '/integracao/rendas']]) {
    app.post(path, escrita(kind, 'criar'));
    app.patch(`${path}/:id`, escrita(kind, 'alterar'));
    app.delete(`${path}/:id`, escrita(kind, 'apagar'));
  }

  app.use('/integracao', (req, res) => res.status(404).json({ error: 'Rota não encontrada' }));

  // CORS: só o site do FinanceOS (FRONTEND_ORIGINS) pode chamar a API pelo navegador.
  const allowed = new Set(origins);
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin) {
      if (!allowed.has(origin)) return res.status(403).json({ error: 'Origem não permitida' });
      res.set({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
      if (req.method === 'OPTIONS') {
        res.set({
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Max-Age': '600',
        });
        return res.status(204).end();
      }
    }
    next();
  });

  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  // Limite de pedidos por IP (só na memória): protege contra abuso e loops do site.
  app.use('/api', rateLimit({ max: 180, windowMs: 60_000 }));

  // Login obrigatório em tudo de /api.
  app.use('/api', async (req, res, next) => {
    if (!verify) return res.status(503).json({ error: 'Login não configurado na API (falta AUTH_URL).' });
    const userId = await verify(bearerToken(req.get('authorization')));
    if (!userId) return res.status(401).json({ error: 'Entre de novo para continuar.' });
    req.userId = userId;
    next();
  });

  app.use('/api', express.json({ limit: '1mb' }));

  app.get('/api/state', async (req, res) => {
    const row = await store.get(req.userId);
    res.json(row ?? { data: {}, version: 0, updatedAt: null });
  });

  app.put('/api/state', async (req, res) => {
    const { data, version, checkpoint } = req.body ?? {};
    if (!Number.isInteger(version) || version < 0) return res.status(400).json({ error: 'Campo "version" inválido' });
    // Ponto de restauração: o site pede antes de mudanças grandes (importar, limpar mês, restaurar).
    if (checkpoint !== undefined && typeof checkpoint !== 'boolean') return res.status(400).json({ error: 'Campo "checkpoint" inválido' });
    const problem = invalidState(data);
    if (problem) return res.status(400).json({ error: `Dados inválidos: ${problem}` });
    const result = await store.save(req.userId, data, version, checkpoint === true);
    if (!result.ok) {
      // Outra aba ou outro aparelho salvou antes: devolve a versão atual para o site.
      const current = await store.get(req.userId);
      return res.status(409).json({ error: 'Os dados mudaram em outro lugar.', ...(current ?? { data: {}, version: 0 }) });
    }
    res.json({ version: result.version, updatedAt: result.updatedAt });
  });

  // Versões anteriores dos dados (últimos 30 dias), para restaurar depois de um engano.
  app.get('/api/history', async (req, res) => {
    res.json({ versions: await store.history(req.userId) });
  });

  app.get('/api/history/:id', async (req, res) => {
    const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;
    const item = id === null ? null : await store.historyItem(req.userId, id);
    if (!item) return res.status(404).json({ error: 'Versão não encontrada' });
    res.json(item);
  });

  // Chaves de integração: o dono cria (a chave aparece só nesta resposta), lista, revoga
  // e decide, chave a chave, se ela pode lançar e alterar (`podeEscrever`, desligado por padrão).
  app.get('/api/keys', async (req, res) => {
    res.json({ keys: await store.listKeys(req.userId) });
  });

  app.post('/api/keys', async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > MAX_KEY_NAME) return res.status(400).json({ error: `Dê um nome à chave (até ${MAX_KEY_NAME} letras).` });
    const podeEscrever = req.body?.podeEscrever ?? false;
    if (typeof podeEscrever !== 'boolean') return res.status(400).json({ error: 'Campo "podeEscrever" inválido: use true ou false.' });
    const { key, hash } = newIntegrationKey();
    const created = await store.createKey(req.userId, name, hash, MAX_KEYS, podeEscrever);
    if (!created) return res.status(400).json({ error: `Limite de ${MAX_KEYS} chaves ativas. Revogue uma para criar outra.` });
    res.status(201).json({ ...created, key });
  });

  app.patch('/api/keys/:id', async (req, res) => {
    const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;
    const podeEscrever = req.body?.podeEscrever;
    if (typeof podeEscrever !== 'boolean') return res.status(400).json({ error: 'Campo "podeEscrever" inválido: use true ou false.' });
    const updated = id === null ? null : await store.setKeyWrite(req.userId, id, podeEscrever);
    if (!updated) return res.status(404).json({ error: 'Chave não encontrada' });
    res.json(updated);
  });

  app.delete('/api/keys/:id', async (req, res) => {
    const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;
    if (id === null || !(await store.revokeKey(req.userId, id))) return res.status(404).json({ error: 'Chave não encontrada' });
    res.status(204).end();
  });

  // "Apagar todos os meus dados" (a conta no Authik continua existindo; fica uma cópia no histórico por 30 dias).
  app.delete('/api/state', async (req, res) => {
    await store.remove(req.userId);
    res.status(204).end();
  });

  app.use((req, res) => res.status(404).json({ error: 'Rota não encontrada' }));

  // Erros inesperados: registra sem dados da conta e responde algo genérico.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Dados grandes demais' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
    log.error(`Erro em ${req.method} ${req.path}: ${err.message}`);
    res.status(500).json({ error: 'Erro interno. Tente de novo em instantes.' });
  });

  return app;
}

function rateLimit({ max, windowMs }) {
  const hits = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.reset <= now) hits.delete(key);
  }, windowMs);
  sweep.unref();
  return (req, res, next) => {
    const now = Date.now();
    const entry = hits.get(req.ip);
    if (!entry || entry.reset <= now) {
      hits.set(req.ip, { count: 1, reset: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.reset - now) / 1000)));
      return res.status(429).json({ error: 'Muitos pedidos. Espere um pouco.' });
    }
    next();
  };
}
