# FinanceOS: contexto para agentes

App de finanças pessoais do dono (João Alberto, designer, pouco de backend; Windows + PowerShell). Responder **sempre em português**, explicar decisões em linguagem simples e escrever passo a passo para o que for operacional.

## Estrutura

- `web/`: React 19 + Vite + TypeScript. Netlify (`netlify.toml` na raiz aponta `base = "web"`).
  - `src/model/`: toda a regra de negócio, sem React (tipos, migração dos dados antigos, contas do mês, preparo do mês, mescla entre aparelhos, categorias). Testes em `model.test.ts` (`npm test`, usa o Node com `--experimental-strip-types`, por isso os imports do modelo levam `.ts`).
  - `src/data.tsx`: carrega e salva na API (versão + mescla de 3 vias em conflito). `src/ui.tsx`: contexto do mês/página e ações com "Desfazer". `src/components/Shell.tsx`: casco do app e todas as janelas.
  - `src/components/Entrada.tsx`: telas de login copiadas do Trackik e adaptadas.
- `api/`: Node 22 + Express 5 + pg (JavaScript ESM, sem build). Railway com Root Directory `api`. `src/app.js` recebe banco e verificador por parâmetro (testes usam `memoryStore` e chaves locais). Testes: `npm test`.

## Decisões (não reabrir sem motivo)

- **Login pelo Authik** (`../authik`, SDK em `web/vendor/*.tgz`, mesma versão do Trackik). Token curto só na memória; API confere com `jose` (`api/src/auth.js`, cópia do `account.ts` do Trackik). Nada de dado financeiro no `localStorage`.
- **Um JSON por conta** (`user_state.data`, um mês por chave `AAAA-MM`) com `version` para concorrência otimista. Os nomes dos campos vêm da versão 1 (`planejado`, `realizado`, `autoReplicar`…) para os dados antigos continuarem valendo; `migrate.ts` normaliza tudo ao carregar.
- Navegar entre meses **não cria nem copia nada**. Mês novo só nasce com um lançamento ou pelo "Preparar/Fechar mês".
- Aportes: `origem` (`conta`/`externo`) + `status` (`feito`/`previsto`). Sobra prevista desconta aportes da conta; "Na conta" só os feitos.
- Cores das séries dos gráficos validadas para daltonismo (renda `#1BAF7A`, despesas `#EB6834`); a tabela em Relatórios é a alternativa acessível.
- **Versões anteriores** (`user_state_history`, 30 dias): a API copia a versão de antes no máximo a cada 6 h e sempre que o site manda `checkpoint: true` (importar, limpar mês, restaurar) ou em "Apagar tudo". Conta excluída no Authik apaga também o histórico (`store.purge`).
- **Parcelas**: `Despesa.parcela = { n, de, grupo }`, uma despesa por mês criada de uma vez (é a exceção ao "mês só nasce com lançamento": a parcela é o lançamento). Parcelas não entram no Preparar mês.
- **Limites por categoria**: `Mes.orcamentos` (categoria → R$). Mês sem limites próprios herda os do anterior mais recente que tenha (`limitesDoMes`); `{}` = sem limites dali em diante.
- **Integração (Jota): leitura sempre, escrita só com permissão por chave** (o dono pediu em 29/11/2026 que o Jota pudesse lançar por voz; antes era só leitura). Outro programa do dono usa uma chave de integração (`Authorization: Bearer fos_…`), criada e revogada em Configurações → Integrações (`/api/keys`). O banco guarda só o SHA-256 da chave (`integration_keys.key_hash`); o texto aparece uma única vez, ao criar. Toda chave lê: `GET /integracao/contas`, `/integracao/mes` (resumo igual ao da Visão geral, despesas, rendas, categorias com limites) e `/integracao/categorias`. Só escreve a chave com `podeEscrever` ligado pelo dono (`can_write`, padrão desligado; chave sem ela recebe 403): `POST`/`PATCH`/`DELETE` em `/integracao/despesas` e `/integracao/rendas`, um lançamento por pedido. **Ficam de fora, na leitura e na escrita**: investimentos (os aportes da conta só entram na conta de `naConta` e `sobraPrevista`), e, na escrita, também saldo inicial, limites, preparar/fechar mês e as próprias chaves. A escrita passa por `store.mutate` (linha travada, em cima da versão mais recente, sobe `version`, histórico pela regra das 6 h e sempre ao apagar): o site aberto com versão antiga recebe 409 e mescla, nunca sobrescreve. `/integracao` fica antes do CORS (pedido com `Origin` leva 403), tem limite de pedidos próprio e não aceita o token do login; a chave não vale em `/api`. O formato das respostas (`api/src/integration.js`, documentado no README) é um contrato com o Jota: não renomear campos sem combinar. Novas fontes de dados (open finance) devem aparecer por essas mesmas rotas.

## Estado (11/10/2026)

No ar desde 09/10/2026: site em `finance.joaoa.com.br` (Netlify), login em `auth.finance.joaoa.com.br` (Authik), API no Railway. O dono começou do zero (sem migrar dados do Clerk). Instalável como app (manifesto + ícones PNG em `web/public`).

Como trabalhar: branch nova, PR, merge só com autorização do dono.
