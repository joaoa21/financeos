# FinanceOS

Finanças pessoais do mês: contas a pagar e a receber, quanto vai sobrar, investimentos rendendo pelo CDI e relatórios. Login pelo **Authik** (autenticador próprio, pasta `../authik`).

```
financeos/
├── web/   → o site (React + Vite + TypeScript), publicado na Netlify
└── api/   → a API (Node + Express + PostgreSQL), publicada no Railway
```

O site e a API ficam no mesmo repositório (como no Trackik): uma mudança que mexe nos dois vai num commit só, e a regra de negócio fica num lugar só (`web/src/model/`). O repositório antigo `financeos-api` pode ser arquivado depois da publicação.

## O que mudou na versão 2 (out/2026)

- **Visual novo** inspirado na Monarch e na família Authik/Trackik: menu lateral no computador, abas embaixo no celular, tema claro/escuro, "ocultar valores".
- **Login pelo Authik** no lugar do Clerk (cadastro, confirmação de e-mail, esqueci a senha, login com Google opcional).
- **Dados só no servidor**, ligados à conta. A versão antiga guardava uma cópia de tudo no navegador: além de expor os dados em computador compartilhado, uma segunda pessoa que entrasse no mesmo navegador recebia os dados da primeira na conta dela.
- **Nada se perde entre abas/aparelhos**: cada salvamento leva o número da versão; se outro aparelho salvou antes, as duas versões são juntadas lançamento por lançamento (`web/src/model/merge.ts`).
- **Indicador de salvamento** ("Tudo salvo" / "Salvando…" / "Sem conexão — tentando de novo") e aviso ao fechar a aba com algo por salvar. Antes, uma falha ao salvar só aparecia no console.
- **Preparar/fechar mês** numa janela só, mostrando exatamente o que vai entrar. Antes, só *navegar* até um mês copiava as despesas recorrentes (e uma despesa apagada voltava sozinha).
- **Categorias** com ícones próprios e sugestão automática pelo nome, gráfico "Para onde vai o dinheiro", "Próximos vencimentos" e atrasados em destaque.
- **Separar o dinheiro**: total do mês por forma de pagamento (cartão, boleto, pix/débito), com quanto falta pagar em cada uma. Na Visão geral e em Lançamentos, onde cada cartão também filtra a lista.
- **Valor pago diferente do previsto** (juros, desconto) e agendamento no banco.
- **Aportes simplificados**: duas perguntas ("de onde vem o dinheiro?" e "já fez?") no lugar dos quatro tipos de impacto.
- **Desfazer** em toda exclusão, inclusive "limpar mês". "Apagar tudo" pede para digitar APAGAR.
- Correções: o arrastar para reordenar não tinha efeito (a lista era reordenada pelo dia), Enter numa confirmação tentava salvar outra coisa, setas trocavam o mês enquanto se digitava o saldo, rendimento do CDB contava o próprio dia do aporte, histórico ignorava os investimentos na sobra, nomes com aspas quebravam a tela (e permitiam injetar código ao importar um arquivo), importação substituía tudo sem perguntar.
- **Segurança da API**: verificação do token do Authik (assinatura, emissor, público e validade), CORS só para o site, limite de pedidos, conferência do formato dos dados, cabeçalhos de segurança, exclusão dos dados de contas excluídas no Authik (LGPD).

Os dados antigos continuam valendo: tudo passa por `web/src/model/migrate.ts` ao carregar (e as despesas antigas ganham uma categoria sugerida pelo nome).

## Rodar no computador

Precisa de Node.js 22 e, para o login, do Authik local (pasta `authik`, com o Docker Desktop aberto).

```powershell
# API (outro terminal)
cd api
npm install
copy .env.example .env    # preencha DATABASE_URL e AUTH_URL=http://auth.financeos.localhost:4000
npm run dev               # http://localhost:3000

# Site
cd web
npm install
npm run dev               # abra http://financeos.localhost:5173
```

No Authik local, cadastre a aplicação `financeos` com URL de autenticação `http://auth.financeos.localhost:4000` e URL do produto `http://financeos.localhost:5173` (veja `authik/docs/sdk.md`).

Testes: `npm test` dentro de `api/` (31 testes: login, versões, formato, CORS, chaves de integração, leitura da integração, contas excluídas) e de `web/` (25 testes: totais por forma de pagamento, migração dos dados antigos, contas do mês, situação, CDI, preparo do mês, mescla entre aparelhos, categorias). `npm run build` em `web/` confere os tipos e gera o site.

## Publicar (passo a passo)

O FinanceOS fica num subdomínio do site pessoal, sem domínio novo:

| Endereço | O que é | Onde roda |
| --- | --- | --- |
| `https://finance.joaoa.com.br` | O site | Netlify |
| `https://auth.finance.joaoa.com.br` | Login (Authik, aplicação `financeos`) | Railway, projeto `authik`, serviço `api` |
| `https://financeos-api-production.up.railway.app` | API do FinanceOS | Railway |
| `nao-responda@conta.joaoa.com.br` | Remetente dos e-mails de confirmação e senha | Resend |

> Por que funciona num subdomínio: a sessão fica num cookie de `auth.finance.joaoa.com.br` e o navegador só o envia para sites do **mesmo domínio-base** (`joaoa.com.br`). Por isso `*.netlify.app` não serve, mas `finance.joaoa.com.br` sim. O cookie é preso ao endereço de login e leva o nome da aplicação, então não se mistura com o portfólio, o blog ou outro produto em `joaoa.com.br`.

Siga na ordem (é o mesmo caminho do Trackik, `authik/docs/integracao-trackik.md`). Todos os registros de DNS vão no painel do **joaoa.com.br** (Hostinger): confira o domínio no topo da página antes de salvar.

### 1. E-mails (Resend)

Em resend.com → **Domains** → adicionar `conta.joaoa.com.br`. Com o DNS na Hostinger, o Resend configura sozinho. O mesmo remetente pode servir para outros projetos pessoais depois.

### 2. Aplicação no Authik

No painel https://app.authik.com.br → seletor de aplicação → **Nova aplicação**:

| Campo | Valor |
| --- | --- |
| Nome interno | `financeos` |
| URL de autenticação | `https://auth.finance.joaoa.com.br` |
| URL do produto | `https://finance.joaoa.com.br` |
| Remetente | `nao-responda@conta.joaoa.com.br` |

Em **Configurações → E-mails**, confira as páginas `https://finance.joaoa.com.br/verificar-email` e `https://finance.joaoa.com.br/redefinir-senha` (o site já tem as duas).

### 3. Endereço de login (Railway, projeto `authik`)

Serviço `api` → **Settings → Networking → Custom Domain** → `auth.finance.joaoa.com.br`, porta 8080. Na Hostinger, crie os registros que o Railway mostrar: o CNAME tem o nome `auth.finance` (a Hostinger completa com `.joaoa.com.br`), mais o TXT de verificação.

### 4. API (Railway, serviço do FinanceOS)

1. No serviço atual da API: **Settings → Source** → trocar o repositório para `joaoa21/financeos` e **Root Directory** = `api`.
2. **Variables**: apagar `CLERK_SECRET_KEY` e `FRONTEND_URL`; criar:
   ```
   AUTH_URL=https://auth.finance.joaoa.com.br
   AUTH_AUDIENCE=financeos
   FRONTEND_ORIGINS=https://finance.joaoa.com.br
   NODE_ENV=production
   ```
   (`DATABASE_URL` continua a mesma.) A API acrescenta sozinha a coluna nova no banco ao ligar.
3. Opcional, para apagar os dados de contas excluídas no Authik (LGPD): crie uma credencial do canal servidor no painel do Authik e adicione `AUTHIK_SERVER_URL=https://api.authik.com.br`, `AUTHIK_CLIENT_ID` e `AUTHIK_CLIENT_SECRET`.

### 5. Site (Netlify)

1. Na Netlify, ligue o site ao repositório `joaoa21/financeos`. O `netlify.toml` na raiz já diz para usar a pasta `web`, e `web/.env.production` já tem os endereços.
2. **Domain management → Add a domain** → `finance.joaoa.com.br`. Na Hostinger, crie o CNAME com nome `finance` apontando para o endereço `*.netlify.app` do site (a Netlify mostra o valor exato).
3. Para mostrar "Continuar com Google": configure a chave do Google na aplicação `financeos` do Authik (`authik/docs/login-google.md`) e adicione `VITE_GOOGLE_LOGIN=1` em `web/.env.production`.

### 6. Trazer seus dados do Clerk para a conta nova

1. Abra `https://finance.joaoa.com.br`, crie sua conta e confirme o e-mail. **Não cadastre nada ainda.**
2. Pegue o ID da conta nova no painel do Authik (aplicação FinanceOS → Usuários → detalhe → copiar ID).
3. No Railway, botão direito no serviço da API → **Copy SSH Command**, cole no PowerShell e rode:
   ```
   npm run contas -- listar
   ```
   Aparece a linha antiga, com o ID do Clerk (começa com `user_`) e quantos meses tem.
4. Ainda no SSH:
   ```
   npm run contas -- mover <ID do Clerk> <ID do Authik>
   ```
5. Recarregue o site: seus meses aparecem.

Caminho alternativo: se o navegador que você usava ainda tem a cópia local da versão antiga, a Visão geral mostra **"Encontramos dados da versão anterior → Trazer para minha conta"** enquanto a conta estiver vazia.

## Endpoints da API

| Método | Rota | O que faz |
| --- | --- | --- |
| GET | `/health` | Saúde |
| GET | `/api/state` | Dados da conta: `{ data, version, updatedAt }` (`version: 0` = conta nova) |
| PUT | `/api/state` | Salva `{ data, version }`. Responde `409` com a versão atual se outro aparelho salvou antes |
| DELETE | `/api/state` | Apaga todos os dados da conta (a conta no Authik continua) |

| GET | `/api/history` e `/api/history/:id` | Versões anteriores dos dados (30 dias) |
| GET | `/api/keys` | Lista as chaves de integração (sem o segredo) |
| POST | `/api/keys` | Cria uma chave `{ name }`. A resposta traz `key`, o texto da chave, **uma única vez** |
| DELETE | `/api/keys/:id` | Revoga uma chave |
| GET | `/integracao/contas?mes=AAAA-MM` | Contas a pagar do mês, só leitura, com chave de integração (veja abaixo) |
| GET | `/integracao/mes?mes=AAAA-MM` | O mês inteiro (resumo, despesas, rendas, categorias com limites), só leitura, sem investimentos |

Todas as rotas `/api` exigem `Authorization: Bearer <token do Authik>`. As rotas `/integracao` exigem `Authorization: Bearer <chave de integração>`.

## Integração com o Jota (leitura das contas a pagar)

O Jota (assistente de voz, outro projeto) precisa saber quais contas vencem para avisar no briefing do dia. Ele não tem como fazer login como uma pessoa, então usa uma **chave de integração**: um texto longo e aleatório que você cria no site e cola nas configurações do Jota.

### O que a chave permite

- **Só ler** as contas a pagar (despesas) de um mês e os totais. Nada de rendas, saldo ou investimentos.
- **Não altera nada**: não marca como paga, não edita, não apaga. As rotas de integração só aceitam leitura (`GET`); qualquer outra coisa responde `405`.
- Não serve para entrar no site nem para as rotas `/api`.
- Não funciona a partir de um navegador (página de internet): é só para programas.
- Vale até você **revogar**. Revogada, para de funcionar na hora.

O FinanceOS **não guarda a chave**, só uma "impressão digital" dela (hash SHA-256). Por isso ela aparece uma única vez, e nem olhando o banco dá para recuperá-la. Quem tiver a chave consegue ler suas contas a pagar: trate como uma senha.

### Criar a chave (passo a passo)

1. Abra o FinanceOS e entre na sua conta.
2. Vá em **Configurações → Integrações** e clique em **Criar chave**.
3. Dê um nome para lembrar onde ela é usada (ex.: `Jota`) e confirme.
4. A chave aparece na tela (começa com `fos_`). Clique em **Copiar**. **Ela não será mostrada de novo.**
5. Cole a chave nas configurações do Jota.

Perdeu a chave ou desconfia que alguém viu? Em **Configurações → Integrações**, clique em **Revogar** na chave e crie outra. A lista mostra quando cada chave foi usada pela última vez. Limite: 10 chaves ativas por conta.

### Como o programa lê as contas

```
GET https://financeos-api-production.up.railway.app/integracao/contas?mes=2026-11
Authorization: Bearer fos_...
```

`mes` é opcional: sem ele, vale o mês atual no horário de Brasília. Resposta:

```json
{
  "mes": "2026-11",
  "atualizadoEm": "2026-11-29T21:43:35.798Z",
  "contas": [
    {
      "id": "a",
      "nome": "Aluguel",
      "valorPrevisto": 1500,
      "valorPago": 1520.5,
      "paga": true,
      "agendada": false,
      "diaVencimento": 5,
      "vencimento": "2026-11-05",
      "formaPagamento": "boleto",
      "categoria": "moradia",
      "parcela": null
    },
    {
      "id": "c",
      "nome": "Notebook",
      "valorPrevisto": 400,
      "valorPago": 0,
      "paga": false,
      "agendada": false,
      "diaVencimento": 31,
      "vencimento": "2026-11-30",
      "formaPagamento": "cartao",
      "categoria": "trabalho",
      "parcela": { "numero": 3, "total": 10, "grupo": "g1" }
    }
  ],
  "totais": { "previsto": 1920.5, "pago": 1520.5, "agendado": 0, "faltaPagar": 400 }
}
```

| Campo | Tipo | O que é |
| --- | --- | --- |
| `mes` | texto `AAAA-MM` | O mês da resposta |
| `atualizadoEm` | data ISO ou `null` | Última vez que os dados da conta foram salvos (`null` = conta sem dados) |
| `contas[].id` | texto | Identificador da despesa dentro do mês |
| `contas[].nome` | texto | Nome da conta |
| `contas[].valorPrevisto` | número (reais) | Valor previsto |
| `contas[].valorPago` | número (reais) | Valor efetivamente pago; `0` enquanto não foi paga |
| `contas[].paga` | `true`/`false` | Já foi paga |
| `contas[].agendada` | `true`/`false` | Pagamento agendado no banco (e ainda não paga) |
| `contas[].diaVencimento` | número de 1 a 31 ou `null` | Dia do vencimento como foi cadastrado (`null` = sem dia) |
| `contas[].vencimento` | texto `AAAA-MM-DD` ou `null` | Data do vencimento neste mês ("dia 31" num mês de 30 dias vira dia 30) |
| `contas[].formaPagamento` | `"boleto"`, `"cartao"`, `"pix"` ou `null` | Forma de pagamento |
| `contas[].categoria` | texto ou `null` | Id da categoria (`moradia`, `contas`, `mercado`…; lista em `web/src/model/categorias.ts`) |
| `contas[].parcela` | objeto ou `null` | Compra parcelada: parcela `numero` de `total`; `grupo` liga as parcelas da mesma compra |
| `totais.previsto` | número | Total das despesas do mês (para as pagas, conta o valor pago) |
| `totais.pago` | número | Soma do que já foi pago |
| `totais.agendado` | número | Soma das agendadas ainda não pagas |
| `totais.faltaPagar` | número | `previsto − pago − agendado` (o mesmo "A pagar" da Visão geral) |

### O mês inteiro (`/integracao/mes`)

Para o Jota mostrar a "Visão geral" e os "Lançamentos", há um segundo endereço, com a mesma chave e as mesmas regras (só leitura, `mes` opcional):

```
GET https://financeos-api-production.up.railway.app/integracao/mes?mes=2026-11
Authorization: Bearer fos_...
```

Ele devolve o resumo do mês, as despesas, as rendas e os gastos por categoria com os limites. **Investimentos ficam de fora**: nenhuma lista, carteira ou rendimento é devolvido. Os aportes que saem da conta só entram na conta de `naConta` e `sobraPrevista`, para os números baterem com a Visão geral do site.

```json
{
  "mes": "2026-11",
  "atualizadoEm": "2026-11-29T21:43:35.798Z",
  "preparado": true,
  "resumo": {
    "saldoInicial": 1000,
    "naConta": 3979.5,
    "sobraPrevista": 3679.5,
    "economia": 0.5299,
    "rendaPrevista": 6000,
    "rendaRecebida": 5000,
    "aReceber": 1000,
    "despesaPrevista": 2820.5,
    "despesaPaga": 1520.5,
    "agendado": 200,
    "aPagar": 1100
  },
  "despesas": [
    {
      "id": "d",
      "nome": "Notebook",
      "valorPrevisto": 400,
      "valorPago": 0,
      "paga": false,
      "agendada": false,
      "diaVencimento": 31,
      "vencimento": "2026-11-30",
      "formaPagamento": "cartao",
      "categoria": "trabalho",
      "parcela": { "numero": 3, "total": 10, "grupo": "g1" },
      "tipo": "fixo",
      "situacao": "hoje"
    }
  ],
  "rendas": [
    {
      "id": "r1",
      "nome": "Salário",
      "valorPrevisto": 5000,
      "valorRecebido": 5000,
      "recebida": true,
      "diaRecebimento": 5,
      "data": "2026-11-05",
      "situacao": "pago"
    }
  ],
  "categorias": [
    { "id": "moradia", "nome": "Moradia", "total": 1520.5, "limite": 1600, "usado": 0.9503 },
    { "id": "contas", "nome": "Contas da casa", "total": 200, "limite": null, "usado": null },
    { "id": null, "nome": "Sem categoria", "total": 100, "limite": null, "usado": null },
    { "id": "lazer", "nome": "Lazer e viagens", "total": 0, "limite": 300, "usado": 0 }
  ]
}
```

| Campo | Tipo | O que é |
| --- | --- | --- |
| `preparado` | `true`/`false` | `false` quando o mês ainda não existe nos dados: as listas vêm vazias e o resumo zerado |
| `resumo.saldoInicial` | número | Saldo com que o mês começou |
| `resumo.naConta` | número | O que deveria estar na conta agora (o "Na conta" da Visão geral) |
| `resumo.sobraPrevista` | número | O que deve sobrar no fim do mês, se tudo acontecer como previsto |
| `resumo.economia` | fração (4 casas) ou `null` | Parte da renda que não vira despesa (`0.5299` = 52,99%); `null` sem renda |
| `resumo.rendaPrevista`, `rendaRecebida`, `aReceber` | número | Renda do mês, o que já entrou e o que falta entrar |
| `resumo.despesaPrevista`, `despesaPaga`, `agendado`, `aPagar` | número | Os mesmos `previsto`, `pago`, `agendado` e `faltaPagar` de `/integracao/contas` |
| `despesas[]` | lista | Cada item igual ao de `contas[]`, mais `tipo` e `situacao` |
| `despesas[].tipo` | `"fixo"` ou `"esporadico"` | Tipo da despesa |
| `despesas[].situacao` | `"pago"`, `"agendado"`, `"atrasado"`, `"hoje"` ou `"pendente"` | Situação vista de hoje, no horário de Brasília (a mesma regra do site) |
| `rendas[].valorPrevisto` | número | Valor previsto |
| `rendas[].valorRecebido` | número | Valor recebido; `0` enquanto não foi recebida |
| `rendas[].recebida` | `true`/`false` | Já entrou |
| `rendas[].diaRecebimento` | 1 a 31 ou `null` | Dia cadastrado |
| `rendas[].data` | texto `AAAA-MM-DD` ou `null` | Data no mês (mesma regra do "dia 31") |
| `rendas[].situacao` | os mesmos valores, menos `"agendado"` | `"pago"` quer dizer recebida |
| `categorias[].id` | texto ou `null` | Id da categoria; `null` = despesas sem categoria |
| `categorias[].nome` | texto | Nome legível (`"Sem categoria"` para `null`) |
| `categorias[].total` | número | Gasto do mês na categoria (para as pagas, conta o valor pago) |
| `categorias[].limite` | número ou `null` | Limite da categoria que vale no mês (os do mês ou, se ele não tiver, os do mês anterior mais recente que tenha) |
| `categorias[].usado` | fração (4 casas) ou `null` | `total ÷ limite` (`1` = no limite, pode passar de 1); `null` sem limite |

Despesas e rendas vêm ordenadas pelo dia (as sem dia, no fim); as categorias, do maior gasto para o menor. Uma categoria com limite e sem gasto aparece com `total: 0`. Todos os campos vêm sempre (os vazios como `null`).

### Ordem e erros

As contas vêm ordenadas pelo dia do vencimento (as sem dia, no fim). Um mês sem lançamentos responde `contas: []` e totais zerados. Erros (valem para os dois endereços): `401` chave errada ou revogada, `400` mês inválido, `405` tentativa de escrita, `429` pedidos demais (limite de 60 por minuto; o cabeçalho `Retry-After` diz quanto esperar).
