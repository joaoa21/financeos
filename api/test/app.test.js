import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createApp } from '../src/app.js';
import { authikVerifier } from '../src/auth.js';
import { fetchDeletedAccounts, purgeDeletedAccounts } from '../src/deleted-accounts.js';
import { memoryStore } from '../src/store.js';
import { invalidState } from '../src/validate.js';

const AUTH_URL = 'https://auth.financeos.test';
const SITE = 'https://app.financeos.test';
// 1º de dezembro às 01:30 em UTC ainda é 30 de novembro (22:30) no horário de Brasília.
const HOJE = '2026-12-01T01:30:00Z';

let server, base, sign, otherKeySign, store;

before(async () => {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  const other = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA' };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const make = (key) => (sub, claims = {}) =>
    new SignJWT({ ...claims })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
      .setSubject(sub)
      .setIssuer(claims.iss ?? AUTH_URL)
      .setAudience(claims.aud ?? 'financeos')
      .setIssuedAt()
      .setExpirationTime(claims.exp ?? '5m')
      .sign(key);
  sign = make(privateKey);
  otherKeySign = make(other.privateKey);
  store = memoryStore();
  const verify = authikVerifier({ authURL: AUTH_URL, audience: 'financeos', keys });
  const app = createApp({ store, verify, origins: [SITE], log: { error() {} }, now: () => new Date(HOJE) });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function call(path, { token, method = 'GET', body, origin } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (origin) headers.origin = origin;
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const month = { saldoInicial: 100, despesas: [{ id: 'a', nome: 'Aluguel', planejado: 1500, realizado: 0 }], rendas: [], investimentos: [] };

describe('login', () => {
  it('recusa pedido sem token, com token de outra chave, outro público ou vencido', async () => {
    assert.equal((await call('/api/state')).status, 401);
    assert.equal((await call('/api/state', { token: await otherKeySign('u1') })).status, 401);
    assert.equal((await call('/api/state', { token: await sign('u1', { aud: 'trackik' }) })).status, 401);
    assert.equal((await call('/api/state', { token: await sign('u1', { iss: 'https://auth.outro.test' }) })).status, 401);
    const expired = await sign('u1', { exp: Math.floor(Date.now() / 1000) - 60 });
    assert.equal((await call('/api/state', { token: expired })).status, 401);
  });

  it('conta nova recebe dados vazios e versão 0', async () => {
    const res = await call('/api/state', { token: await sign('nova') });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { data: {}, version: 0, updatedAt: null });
  });
});

describe('salvar', () => {
  it('salva, devolve versão nova e cada conta só vê os próprios dados', async () => {
    const token = await sign('joao');
    const saved = await call('/api/state', { token, method: 'PUT', body: { data: { '2026-10': month }, version: 0 } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.version, 1);
    const read = await call('/api/state', { token });
    assert.deepEqual(read.body.data, { '2026-10': month });
    const other = await call('/api/state', { token: await sign('maria') });
    assert.deepEqual(other.body.data, {});
  });

  it('recusa salvar em cima de uma versão antiga (outra aba salvou antes) e devolve a atual', async () => {
    const token = await sign('conflito');
    await call('/api/state', { token, method: 'PUT', body: { data: { '2026-10': month }, version: 0 } });
    await call('/api/state', { token, method: 'PUT', body: { data: {}, version: 1 } });
    const stale = await call('/api/state', { token, method: 'PUT', body: { data: { '2026-11': month }, version: 1 } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.version, 2);
    assert.deepEqual(stale.body.data, {});
  });

  it('recusa dados com formato errado', async () => {
    const token = await sign('formato');
    for (const data of [null, [], { abc: month }, { '2026-13': month }, { '2026-10': { despesas: 'x' } }, { '2026-10': { saldoInicial: 'x' } }]) {
      const res = await call('/api/state', { token, method: 'PUT', body: { data, version: 0 } });
      assert.equal(res.status, 400, JSON.stringify(data));
    }
    const noVersion = await call('/api/state', { token, method: 'PUT', body: { data: {} } });
    assert.equal(noVersion.status, 400);
  });

  it('apaga todos os dados da conta', async () => {
    const token = await sign('apagar');
    await call('/api/state', { token, method: 'PUT', body: { data: { '2026-10': month }, version: 0 } });
    assert.equal((await call('/api/state', { token, method: 'DELETE' })).status, 204);
    assert.deepEqual((await call('/api/state', { token })).body.data, {});
  });
});

describe('versões anteriores', () => {
  it('guarda a versão anterior no máximo a cada 6 horas, ou sempre que o site pede', async () => {
    let agora = Date.parse('2026-10-11T10:00:00Z');
    const memory = memoryStore({ now: () => agora });
    await memory.save('u', { '2026-10': month }, 0);
    await memory.save('u', { '2026-10': { ...month, saldoInicial: 1 } }, 1);
    await memory.save('u', { '2026-10': { ...month, saldoInicial: 2 } }, 2);
    assert.equal((await memory.history('u')).length, 1, 'só a primeira troca da sessão');
    await memory.save('u', {}, 3, true);
    assert.equal((await memory.history('u')).length, 2, 'ponto de restauração pedido pelo site');
    agora += 7 * 60 * 60 * 1000;
    await memory.save('u', { '2026-10': month }, 4);
    assert.equal((await memory.history('u')).length, 2, 'versão vazia não vai para o histórico');
    await memory.save('u', { '2026-11': month }, 5);
    assert.equal((await memory.history('u')).length, 3, 'primeira troca com dados depois de 6 horas');
    agora += 31 * 24 * 60 * 60 * 1000;
    assert.equal((await memory.history('u')).length, 0, 'some depois de 30 dias');
    assert.equal(await memory.prune(), 3);
  });

  it('lista e devolve as versões só da própria conta; apagar tudo deixa uma cópia', async () => {
    const token = await sign('historico');
    await call('/api/state', { token, method: 'PUT', body: { data: { '2026-10': month }, version: 0 } });
    await call('/api/state', { token, method: 'DELETE' });
    const lista = await call('/api/history', { token });
    assert.equal(lista.status, 200);
    assert.equal(lista.body.versions.length, 1);
    assert.equal(lista.body.versions[0].months, 1);
    const id = lista.body.versions[0].id;
    const item = await call(`/api/history/${id}`, { token });
    assert.deepEqual(item.body.data, { '2026-10': month });
    assert.equal((await call(`/api/history/${id}`, { token: await sign('intruso') })).status, 404);
    assert.equal((await call('/api/history/abc', { token })).status, 404);
    assert.equal((await call('/api/state', { token, method: 'PUT', body: { data: {}, version: 0, checkpoint: 'sim' } })).status, 400);
  });

  it('conta excluída no Authik perde também o histórico', async () => {
    const memory = memoryStore();
    await memory.save('x', { '2026-10': month }, 0);
    await memory.remove('x');
    assert.equal((await memory.history('x')).length, 1);
    assert.equal(await memory.purge('x'), true);
    assert.equal((await memory.history('x')).length, 0);
  });
});

describe('navegador', () => {
  it('só o site do FinanceOS passa pelo CORS', async () => {
    const ok = await call('/api/state', { token: await sign('x'), origin: SITE });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('access-control-allow-origin'), SITE);
    const blocked = await call('/api/state', { token: await sign('x'), origin: 'https://malicioso.test' });
    assert.equal(blocked.status, 403);
    const preflight = await fetch(`${base}/api/state`, { method: 'OPTIONS', headers: { origin: SITE } });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get('access-control-allow-methods'), /PUT/);
  });

  it('responde com cabeçalhos de segurança e sem cache', async () => {
    const res = await call('/health');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-powered-by'), null);
  });
});

describe('validação', () => {
  it('aceita o formato real dos dados (inclusive investimentos com aportes)', () => {
    const data = {
      '2026-10': {
        saldoInicial: 0,
        despesas: [{ id: '1', nome: 'Luz', planejado: 200, realizado: 0, tipo: 'fixo', subtipo: 'boleto', data: 10, autoReplicar: true, agendado: false }],
        rendas: [{ id: '2', nome: 'Salário', planejado: 5000, realizado: 5000, data: 5 }],
        investimentos: [
          { id: '3', nome: 'CDB', tipo: 'CDB', percentualCDI: 110, valorBase: { valor: 1000, data: '2026-10-01' }, aportes: [{ id: '4', valor: 100, data: '2026-10-05', origem: 'conta', status: 'feito' }] },
        ],
      },
    };
    assert.equal(invalidState(data), null);
  });
});

describe('chaves de integração', () => {
  it('cria (a chave aparece uma única vez), lista sem o segredo e revoga', async () => {
    const token = await sign('dono-chaves');
    const criada = await call('/api/keys', { token, method: 'POST', body: { name: '  Jota  ' } });
    assert.equal(criada.status, 201);
    assert.match(criada.body.key, /^fos_[A-Za-z0-9_-]{43}$/);
    assert.equal(criada.body.name, 'Jota');
    assert.equal(criada.body.lastUsedAt, null);
    assert.equal(criada.body.revokedAt, null);

    const lista = await call('/api/keys', { token });
    assert.equal(lista.status, 200);
    assert.deepEqual(Object.keys(lista.body.keys[0]).sort(), ['createdAt', 'id', 'lastUsedAt', 'name', 'revokedAt']);
    assert.ok(!JSON.stringify(lista.body).includes(criada.body.key), 'a lista não traz a chave');

    assert.equal((await call(`/api/keys/${criada.body.id}`, { token, method: 'DELETE' })).status, 204);
    const depois = await call('/api/keys', { token });
    assert.ok(depois.body.keys[0].revokedAt);
  });

  it('o banco guarda só o hash, nunca a chave', async () => {
    const memory = memoryStore();
    const guardado = [];
    const createKey = memory.createKey;
    memory.createKey = (...args) => {
      guardado.push(args);
      return createKey(...args);
    };
    const local = createApp({ store: memory, verify: async () => 'u', origins: [], log: { error() {} } });
    const srv = await new Promise((resolve) => {
      const s = local.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/keys`, {
        method: 'POST',
        headers: { authorization: 'Bearer x', 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Jota' }),
      });
      const { key } = await res.json();
      assert.ok(!JSON.stringify(guardado).includes(key));
      assert.equal(guardado[0][2], createHash('sha256').update(key).digest('hex'));
    } finally {
      srv.close();
    }
  });

  it('exige login, nome válido e respeita o limite de chaves; cada conta só mexe nas suas', async () => {
    assert.equal((await call('/api/keys')).status, 401);
    assert.equal((await call('/api/keys', { method: 'POST', body: { name: 'x' } })).status, 401);
    const token = await sign('dono-limite');
    for (const name of [undefined, '', '   ', 5, 'x'.repeat(61)]) {
      assert.equal((await call('/api/keys', { token, method: 'POST', body: { name } })).status, 400, String(name));
    }
    const ids = [];
    for (let i = 0; i < 10; i++) ids.push((await call('/api/keys', { token, method: 'POST', body: { name: `Chave ${i}` } })).body.id);
    assert.equal((await call('/api/keys', { token, method: 'POST', body: { name: 'Demais' } })).status, 400);
    assert.equal((await call(`/api/keys/${ids[0]}`, { token: await sign('intruso'), method: 'DELETE' })).status, 404);
    assert.equal((await call('/api/keys/abc', { token, method: 'DELETE' })).status, 404);
    assert.equal((await call(`/api/keys/${ids[0]}`, { token, method: 'DELETE' })).status, 204);
    assert.equal((await call('/api/keys', { token, method: 'POST', body: { name: 'Agora cabe' } })).status, 201);
    assert.deepEqual((await call('/api/keys', { token: await sign('intruso') })).body.keys, []);
  });
});

describe('integração (leitura das contas)', () => {
  const novembro = {
    saldoInicial: 0,
    rendas: [{ id: 'r', nome: 'Salário', planejado: 5000, realizado: 5000, recebido: true }],
    investimentos: [],
    despesas: [
      { id: 'c', nome: 'Notebook', planejado: 400, realizado: 0, pago: false, tipo: 'fixo', subtipo: 'cartao', data: 31, autoReplicar: false, agendado: false, categoria: 'trabalho', parcela: { n: 3, de: 10, grupo: 'g1' } },
      { id: 'a', nome: 'Aluguel', planejado: 1500, realizado: 1520.5, pago: true, tipo: 'fixo', subtipo: 'boleto', data: 5, autoReplicar: true, agendado: false, categoria: 'moradia' },
      { id: 'b', nome: 'Luz', planejado: 200, realizado: 0, pago: false, tipo: 'fixo', subtipo: 'boleto', data: 10, autoReplicar: true, agendado: true, categoria: 'contas' },
      { id: 'd', nome: 'Presente', planejado: 100, realizado: 0, pago: false, tipo: 'esporadico', subtipo: null, data: null, autoReplicar: false, agendado: false, categoria: null },
    ],
  };
  let token, chave, chaveId;

  before(async () => {
    token = await sign('dono-integracao');
    await call('/api/state', { token, method: 'PUT', body: { data: { '2026-11': novembro, '2026-12': month }, version: 0 } });
    const criada = await call('/api/keys', { token, method: 'POST', body: { name: 'Jota' } });
    chave = criada.body.key;
    chaveId = criada.body.id;
  });

  it('devolve as contas do mês pedido, com o formato combinado e os totais', async () => {
    const res = await call('/integracao/contas?mes=2026-11', { token: chave });
    assert.equal(res.status, 200);
    assert.equal(res.body.mes, '2026-11');
    assert.ok(res.body.atualizadoEm);
    assert.deepEqual(res.body.contas, [
      { id: 'a', nome: 'Aluguel', valorPrevisto: 1500, valorPago: 1520.5, paga: true, agendada: false, diaVencimento: 5, vencimento: '2026-11-05', formaPagamento: 'boleto', categoria: 'moradia', parcela: null },
      { id: 'b', nome: 'Luz', valorPrevisto: 200, valorPago: 0, paga: false, agendada: true, diaVencimento: 10, vencimento: '2026-11-10', formaPagamento: 'boleto', categoria: 'contas', parcela: null },
      { id: 'c', nome: 'Notebook', valorPrevisto: 400, valorPago: 0, paga: false, agendada: false, diaVencimento: 31, vencimento: '2026-11-30', formaPagamento: 'cartao', categoria: 'trabalho', parcela: { numero: 3, total: 10, grupo: 'g1' } },
      { id: 'd', nome: 'Presente', valorPrevisto: 100, valorPago: 0, paga: false, agendada: false, diaVencimento: null, vencimento: null, formaPagamento: null, categoria: null, parcela: null },
    ]);
    assert.deepEqual(res.body.totais, { previsto: 2220.5, pago: 1520.5, agendado: 200, faltaPagar: 500 });
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.ok(!('rendas' in res.body) && !('saldoInicial' in res.body), 'só as contas a pagar');
  });

  it('sem "mes", usa o mês atual no horário de Brasília; mês sem lançamentos vem vazio', async () => {
    const atual = await call('/integracao/contas', { token: chave });
    assert.equal(atual.body.mes, '2026-11');
    assert.equal(atual.body.contas.length, 4);
    const vazio = await call('/integracao/contas?mes=2027-03', { token: chave });
    assert.equal(vazio.status, 200);
    assert.deepEqual(vazio.body.contas, []);
    assert.deepEqual(vazio.body.totais, { previsto: 0, pago: 0, agendado: 0, faltaPagar: 0 });
    for (const mes of ['2026-13', 'novembro', '2026-1', '']) {
      assert.equal((await call(`/integracao/contas?mes=${mes}`, { token: chave })).status, 400, mes);
    }
  });

  it('registra o último uso da chave', async () => {
    await call('/integracao/contas', { token: chave });
    const lista = await call('/api/keys', { token });
    assert.ok(lista.body.keys.find((k) => k.id === chaveId).lastUsedAt);
  });

  it('recusa pedido sem chave, com chave errada ou com o token do login', async () => {
    assert.equal((await call('/integracao/contas')).status, 401);
    assert.equal((await call('/integracao/contas', { token: `fos_${'A'.repeat(43)}` })).status, 401);
    assert.equal((await call('/integracao/contas', { token: 'qualquer-coisa' })).status, 401);
    assert.equal((await call('/integracao/contas', { token })).status, 401);
  });

  it('a chave não entra nas rotas do site (/api)', async () => {
    assert.equal((await call('/api/state', { token: chave })).status, 401);
    assert.equal((await call('/api/keys', { token: chave })).status, 401);
    assert.equal((await call('/api/state', { token: chave, method: 'PUT', body: { data: {}, version: 1 } })).status, 401);
  });

  it('não aceita escrita: só GET, e nada muda nos dados', async () => {
    const antes = await call('/api/state', { token });
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of ['/integracao/contas', '/integracao/contas/a', '/integracao/state', '/integracao']) {
        const res = await call(path, { token: chave, method, body: method === 'DELETE' ? undefined : { pago: true } });
        assert.equal(res.status, 405, `${method} ${path}`);
        assert.equal(res.headers.get('allow'), 'GET');
      }
    }
    assert.equal((await call('/integracao/outra-coisa', { token: chave })).status, 404);
    const depois = await call('/api/state', { token });
    assert.deepEqual(depois.body, antes.body);
  });

  it('não responde a navegadores (sem CORS)', async () => {
    assert.equal((await call('/integracao/contas', { token: chave, origin: SITE })).status, 403);
    const preflight = await fetch(`${base}/integracao/contas`, { method: 'OPTIONS', headers: { origin: SITE } });
    assert.equal(preflight.status, 403);
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
  });

  it('tem limite de pedidos próprio', async () => {
    const memory = memoryStore();
    const local = createApp({ store: memory, verify: null, origins: [], log: { error() {} } });
    const srv = await new Promise((resolve) => {
      const s = local.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const url = `http://127.0.0.1:${srv.address().port}/integracao/contas`;
      let ultimo;
      for (let i = 0; i < 61; i++) ultimo = await fetch(url);
      assert.equal(ultimo.status, 429);
      assert.ok(ultimo.headers.get('retry-after'));
    } finally {
      srv.close();
    }
  });

  it('chave revogada deixa de valer na hora; conta excluída no Authik perde as chaves', async () => {
    assert.equal((await call(`/api/keys/${chaveId}`, { token, method: 'DELETE' })).status, 204);
    assert.equal((await call('/integracao/contas', { token: chave })).status, 401);

    const memory = memoryStore();
    await memory.createKey('x', 'Jota', 'hash-x', 10);
    assert.equal(await memory.useKey('hash-x'), 'x');
    assert.equal(await memory.purge('x'), true);
    assert.equal(await memory.useKey('hash-x'), null);
  });
});

describe('contas excluídas no Authik', () => {
  it('percorre as páginas e apaga só quem tinha dados', async () => {
    const memory = memoryStore();
    await memory.save('excluida', { '2026-10': month }, 0);
    await memory.save('ativa', { '2026-10': month }, 0);
    const pages = {
      '': { accounts: [{ userId: 'excluida' }], next: 'p2' },
      p2: { accounts: [{ userId: 'sem-dados' }], next: null },
    };
    const fakeFetch = async (url, init) => {
      assert.match(init.headers.authorization, /^Basic /);
      return Response.json(pages[url.searchParams.get('cursor') ?? '']);
    };
    const config = { url: 'https://api.authik.test', clientId: 'id', clientSecret: 'seg', fetch: fakeFetch };
    const result = await purgeDeletedAccounts(memory, config);
    assert.deepEqual(result, { deletedAccounts: 2, purged: 1 });
    assert.equal(await memory.get('excluida'), null);
    assert.ok(await memory.get('ativa'));
  });

  it('se o Authik falhar, não apaga nada', async () => {
    const config = { url: 'https://api.authik.test', clientId: 'id', clientSecret: 'x', fetch: async () => Response.json({ code: 'X' }, { status: 401 }) };
    await assert.rejects(fetchDeletedAccounts(config, new Date()), /401/);
  });
});
