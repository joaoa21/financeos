import { useEffect, useRef, useState } from 'react';
import { type Chave, OfflineError, UnauthorizedError, type Versao } from '../api.ts';
import { exportarCsvMes, exportarJson, lerJson } from '../arquivos.ts';
import { Field, Segmented, Switch } from '../components/Form.tsx';
import { IconCopy, IconDownload, IconHistory, IconLogout, IconPlus, IconTrash, IconUpload } from '../components/Icons.tsx';
import { Modal } from '../components/Modal.tsx';
import { useToast } from '../components/Toast.tsx';
import { useData } from '../data.tsx';
import { plural } from '../format.ts';
import { monthName } from '../model/dates.ts';
import { emptyMonth } from '../model/migrate.ts';
import type { Estado } from '../model/types.ts';
import { type Tema, usePrefs } from '../prefs.tsx';
import { useUi } from '../ui.tsx';

export function Configuracoes({ user, onLogout }: { user: { name: string; email: string }; onLogout: () => void }) {
  const { estado, replace, wipe } = useData();
  const prefs = usePrefs();
  const ui = useUi();
  const toast = useToast();
  const arquivo = useRef<HTMLInputElement>(null);
  const [importando, setImportando] = useState<Estado | null>(null);
  const [apagar, setApagar] = useState(false);
  const [versoes, setVersoes] = useState(false);
  const meses = Object.keys(estado).length;

  async function escolher(file: File | undefined) {
    if (!file) return;
    try {
      setImportando(await lerJson(file));
    } catch (err) {
      toast((err as Error).message, { tipo: 'erro' });
    }
  }

  return (
    <div className="pagina pagina--estreita">
      <section className="cartao ajuste">
        <h2>Conta</h2>
        <div className="ajuste__linha">
          <div>
            <strong>{user.name || 'Sem nome'}</strong>
            <span className="campo-ajuda">{user.email}</span>
          </div>
          <button type="button" className="btn btn--secundario" onClick={onLogout}>
            <IconLogout size={16} /> Sair
          </button>
        </div>
        <p className="campo-ajuda">O login é feito pelo Authik. Para trocar a senha, use "Esqueci minha senha" na tela de entrada.</p>
      </section>

      <section className="cartao ajuste">
        <h2>Aparência</h2>
        <div className="ajuste__linha">
          <span>Tema</span>
          <Segmented<Tema>
            ariaLabel="Tema"
            value={prefs.tema}
            onChange={prefs.setTema}
            options={[
              { value: 'claro', label: 'Claro' },
              { value: 'escuro', label: 'Escuro' },
              { value: 'sistema', label: 'Automático' },
            ]}
          />
        </div>
        <Switch checked={prefs.ocultar} onChange={prefs.setOcultar} label="Ocultar valores" hint="Mostra R$ ••••• no lugar dos valores — útil para abrir o app em público. Atalho: o olho no topo." />
      </section>

      <section className="cartao ajuste">
        <h2>Seus dados</h2>
        <p className="campo-ajuda">
          {meses ? `${plural(meses, 'mês registrado', 'meses registrados')}. ` : ''}Os dados ficam guardados no servidor do FinanceOS, ligados à sua conta, e são salvos sozinhos a cada alteração.
        </p>
        <div className="ajuste__botoes">
          <button type="button" className="btn btn--secundario" onClick={() => exportarJson(estado)} disabled={!meses}>
            <IconDownload size={16} /> Baixar cópia de segurança (JSON)
          </button>
          <button type="button" className="btn btn--secundario" onClick={() => exportarCsvMes(estado[ui.mes] ?? emptyMonth(), ui.mes, ui.cdi.anual)} disabled={!estado[ui.mes]}>
            <IconDownload size={16} /> Planilha de {monthName(ui.mes)} (CSV)
          </button>
          <button type="button" className="btn btn--secundario" onClick={() => arquivo.current?.click()}>
            <IconUpload size={16} /> Importar cópia de segurança
          </button>
          <input
            ref={arquivo}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              void escolher(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      </section>

      <section className="cartao ajuste">
        <h2>Versões anteriores</h2>
        <div className="ajuste__linha">
          <span className="campo-ajuda">
            O FinanceOS guarda sozinho uma cópia dos seus dados a cada sessão de uso e antes de importar, limpar um mês ou apagar tudo. Cada cópia fica 30 dias.
          </span>
          <button type="button" className="btn btn--secundario" onClick={() => setVersoes(true)}>
            <IconHistory size={16} /> Ver versões
          </button>
        </div>
      </section>

      <Integracoes />

      <section className="cartao ajuste ajuste--perigo">
        <h2>Zona de perigo</h2>
        <div className="ajuste__linha">
          <div>
            <strong>Apagar todos os dados</strong>
            <span className="campo-ajuda">Remove todos os meses do servidor. A conta continua existindo.</span>
          </div>
          <button type="button" className="btn btn--perigo" onClick={() => setApagar(true)} disabled={!meses}>
            <IconTrash size={16} /> Apagar tudo
          </button>
        </div>
      </section>

      {importando && (
        <ImportarModal
          estado={estado}
          novo={importando}
          onClose={() => setImportando(null)}
          onImport={(juntar) => {
            const antes = estado;
            replace(juntar ? { ...estado, ...importando } : importando, { checkpoint: true });
            setImportando(null);
            toast(`${plural(Object.keys(importando).length, "mês importado", "meses importados")}.`, { acao: { label: "Desfazer", onClick: () => replace(antes) } });
          }}
        />
      )}

      {versoes && <VersoesModal onClose={() => setVersoes(false)} />}

      {apagar && <ApagarTudo onClose={() => setApagar(false)} onConfirm={async () => {
        try {
          await wipe();
          toast('Todos os dados foram apagados.');
          setApagar(false);
        } catch {
          toast('Não foi possível apagar agora. Tente de novo.', { tipo: 'erro' });
        }
      }} />}
    </div>
  );
}

function ImportarModal({ estado, novo, onClose, onImport }: { estado: Estado; novo: Estado; onClose: () => void; onImport: (juntar: boolean) => void }) {
  const [modo, setModo] = useState<"juntar" | "substituir">("juntar");
  const chaves = Object.keys(novo).sort();
  const repetidos = chaves.filter((k) => k in estado).length;
  return (
    <Modal
      title="Importar cópia de segurança"
      onClose={onClose}
      onSubmit={() => onImport(modo === "juntar")}
      footer={
        <>
          <button type="button" className="btn btn--secundario" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn">
            Importar
          </button>
        </>
      }
    >
      <div className="texto-modal">
        <p>
          O arquivo tem {plural(chaves.length, "mês", "meses")} ({monthName(chaves[0]!)} a {monthName(chaves[chaves.length - 1]!)}).
        </p>
        <Segmented
          ariaLabel="Como importar"
          value={modo}
          onChange={setModo}
          options={[
            { value: "juntar", label: "Juntar com os meus" },
            { value: "substituir", label: "Substituir tudo" },
          ]}
        />
        <p className="campo-ajuda">
          {modo === "juntar"
            ? repetidos
              ? `${plural(repetidos, "mês que já existe será trocado", "meses que já existem serão trocados")} pela versão do arquivo; os outros continuam.`
              : "Os meses do arquivo entram junto com os que você já tem."
            : "Tudo o que está na conta hoje é trocado pelo conteúdo do arquivo."}{" "}
          Dá para desfazer logo depois.
        </p>
      </div>
    </Modal>
  );
}

/** "Hoje às 14:32", "Ontem às 09:10" ou "5 de out. às 18:00". */
function quando(iso: string): string {
  const data = new Date(iso);
  const hora = data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const dia = (d: Date) => d.toDateString();
  const ontem = new Date();
  ontem.setDate(ontem.getDate() - 1);
  if (dia(data) === dia(new Date())) return `Hoje às ${hora}`;
  if (dia(data) === dia(ontem)) return `Ontem às ${hora}`;
  return `${data.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' })} às ${hora}`;
}

function VersoesModal({ onClose }: { onClose: () => void }) {
  const { versoes, restaurar, replace } = useData();
  const toast = useToast();
  const [lista, setLista] = useState<Versao[] | null>(null);
  const [erro, setErro] = useState(false);
  const [escolhida, setEscolhida] = useState<number | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let vivo = true;
    versoes()
      .then((v) => vivo && setLista(v))
      .catch(() => vivo && setErro(true));
    return () => {
      vivo = false;
    };
  }, [versoes]);

  async function confirmar(v: Versao) {
    setOcupado(true);
    try {
      const antes = await restaurar(v.id);
      toast(`Dados de ${quando(v.savedAt).toLowerCase()} restaurados.`, {
        acao: { label: 'Desfazer', onClick: () => replace(antes, { checkpoint: true }) },
        duracao: 10000,
      });
      onClose();
    } catch {
      toast('Não foi possível restaurar agora. Tente de novo.', { tipo: 'erro' });
      setOcupado(false);
    }
  }

  return (
    <Modal
      title="Versões anteriores"
      subtitle="Escolha uma para voltar os dados àquele momento."
      onClose={onClose}
      footer={
        <button type="button" className="btn btn--secundario" onClick={onClose}>
          Fechar
        </button>
      }
    >
      {erro ? (
        <p className="texto-modal">Não conseguimos buscar as versões. Confira sua internet e tente de novo.</p>
      ) : !lista ? (
        <p className="texto-modal" aria-busy="true">Buscando versões…</p>
      ) : !lista.length ? (
        <p className="texto-modal">Ainda não há versões anteriores. A primeira cópia é feita na próxima vez que você mudar algo.</p>
      ) : (
        <ul className="versoes">
          {lista.map((v) => (
            <li key={v.id} className="versoes__item">
              <span className="versoes__texto">
                <strong>{quando(v.savedAt)}</strong>
                <span className="campo-ajuda">{plural(v.months, 'mês', 'meses')}</span>
              </span>
              {escolhida === v.id ? (
                <span className="versoes__acoes">
                  <button type="button" className="btn btn--fantasma btn--pequeno" onClick={() => setEscolhida(null)} disabled={ocupado}>
                    Cancelar
                  </button>
                  <button type="button" className="btn btn--pequeno" onClick={() => void confirmar(v)} disabled={ocupado}>
                    {ocupado ? 'Restaurando…' : 'Sim, restaurar'}
                  </button>
                </span>
              ) : (
                <button type="button" className="btn btn--secundario btn--pequeno" onClick={() => setEscolhida(v.id)} disabled={ocupado}>
                  Restaurar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!!lista?.length && <p className="campo-ajuda">Restaurar troca todos os seus dados pelos daquela versão. A versão atual também fica guardada, e dá para desfazer logo depois.</p>}
    </Modal>
  );
}

/** Chaves para um programa de confiança (o assistente Jota) ler o mês e, se permitido, lançar. */
function Integracoes() {
  const { chaves } = useData();
  const toast = useToast();
  const [lista, setLista] = useState<Chave[] | null>(null);
  const [erro, setErro] = useState(false);
  const [criando, setCriando] = useState(false);
  const [escolhida, setEscolhida] = useState<number | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    let vivo = true;
    chaves
      .listar()
      .then((l) => vivo && setLista(l))
      .catch(() => vivo && setErro(true));
    return () => {
      vivo = false;
    };
  }, [chaves]);

  async function revogar(chave: Chave) {
    setOcupado(true);
    try {
      await chaves.revogar(chave.id);
      setLista((l) => (l ?? []).filter((c) => c.id !== chave.id));
      toast(`Chave "${chave.name}" revogada. Ela já não funciona mais.`);
    } catch {
      toast('Não foi possível revogar agora. Tente de novo.', { tipo: 'erro' });
    } finally {
      setOcupado(false);
      setEscolhida(null);
    }
  }

  async function permitir(chave: Chave, podeEscrever: boolean) {
    setOcupado(true);
    try {
      const nova = await chaves.permitirEscrita(chave.id, podeEscrever);
      setLista((l) => (l ?? []).map((c) => (c.id === nova.id ? nova : c)));
      toast(podeEscrever ? `"${chave.name}" agora pode lançar e alterar despesas e rendas.` : `"${chave.name}" voltou a ser só de leitura.`);
    } catch {
      toast('Não foi possível mudar a permissão agora. Tente de novo.', { tipo: 'erro' });
    } finally {
      setOcupado(false);
    }
  }

  const ativas = lista?.filter((c) => !c.revokedAt) ?? [];

  return (
    <section className="cartao ajuste">
      <h2>Integrações</h2>
      <div className="ajuste__linha">
        <span className="campo-ajuda">
          Uma chave deixa um programa seu (como o assistente Jota) <strong>ler</strong> despesas, rendas e o resumo do mês, sem precisar do seu login. Ela só consegue lançar, alterar ou apagar se você ligar essa permissão, e você pode revogá-la quando quiser.
        </span>
        <button type="button" className="btn btn--secundario" onClick={() => setCriando(true)} disabled={!lista}>
          <IconPlus size={16} /> Criar chave
        </button>
      </div>

      {erro ? (
        <p className="campo-ajuda">Não conseguimos buscar as chaves. Confira sua internet e recarregue a página.</p>
      ) : !lista ? (
        <p className="campo-ajuda" aria-busy="true">Buscando chaves…</p>
      ) : (
        !!ativas.length && (
          <ul className="versoes">
            {ativas.map((c) => (
              <li key={c.id} className="versoes__item chave">
                <span className="versoes__texto">
                  <span className="chave__nome">
                    <strong>{c.name}</strong>
                    <span className={`selo${c.podeEscrever ? ' selo--hoje' : ''}`}>{c.podeEscrever ? 'Lê e lança' : 'Só leitura'}</span>
                  </span>
                  <span className="campo-ajuda">
                    Criada {quando(c.createdAt).toLowerCase()} · {c.lastUsedAt ? `último uso ${quando(c.lastUsedAt).toLowerCase()}` : 'nunca usada'}
                  </span>
                  <Switch
                    checked={c.podeEscrever}
                    onChange={(ligado) => void permitir(c, ligado)}
                    disabled={ocupado}
                    label="Pode lançar e alterar despesas e rendas"
                  />
                </span>
                {escolhida === c.id ? (
                  <span className="versoes__acoes">
                    <button type="button" className="btn btn--fantasma btn--pequeno" onClick={() => setEscolhida(null)} disabled={ocupado}>
                      Cancelar
                    </button>
                    <button type="button" className="btn btn--perigo btn--pequeno" onClick={() => void revogar(c)} disabled={ocupado}>
                      {ocupado ? 'Revogando…' : 'Sim, revogar'}
                    </button>
                  </span>
                ) : (
                  <button type="button" className="btn btn--secundario btn--pequeno" onClick={() => setEscolhida(c.id)} disabled={ocupado}>
                    Revogar
                  </button>
                )}
              </li>
            ))}
          </ul>
        )
      )}

      {criando && <CriarChaveModal onClose={() => setCriando(false)} onCriada={(c) => setLista((l) => [c, ...(l ?? [])])} />}
    </section>
  );
}

function CriarChaveModal({ onClose, onCriada }: { onClose: () => void; onCriada: (chave: Chave) => void }) {
  const { chaves } = useData();
  const toast = useToast();
  const [nome, setNome] = useState('Jota');
  const [podeEscrever, setPodeEscrever] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [segredo, setSegredo] = useState<string | null>(null);

  async function criar() {
    if (ocupado) return;
    if (!nome.trim()) return setErro('Dê um nome para lembrar onde a chave é usada.');
    setOcupado(true);
    setErro(null);
    try {
      const { key, ...chave } = await chaves.criar(nome.trim(), podeEscrever);
      onCriada(chave);
      setSegredo(key);
    } catch (err) {
      setErro(err instanceof OfflineError || err instanceof UnauthorizedError ? 'Não foi possível criar agora. Tente de novo.' : (err as Error).message);
    } finally {
      setOcupado(false);
    }
  }

  async function copiar() {
    try {
      await navigator.clipboard.writeText(segredo!);
      toast('Chave copiada.');
    } catch {
      toast('Não deu para copiar sozinho: selecione a chave e copie com Ctrl+C.', { tipo: 'erro' });
    }
  }

  if (segredo) {
    return (
      <Modal
        title="Copie a chave agora"
        subtitle="Ela não será mostrada de novo."
        onClose={onClose}
        footer={
          <button type="button" className="btn" onClick={onClose}>
            Já copiei
          </button>
        }
      >
        <div className="texto-modal">
          <div className="chave-segredo">
            <input className="campo" readOnly value={segredo} aria-label="Chave de integração" onFocus={(e) => e.target.select()} />
            <button type="button" className="btn btn--secundario" onClick={() => void copiar()} data-autofocus>
              <IconCopy size={16} /> Copiar
            </button>
          </div>
          <p className="campo-ajuda">
            Cole a chave no programa que vai usá-la (no Jota, nas configurações dele). O FinanceOS não guarda o texto da chave: se você perder, é só revogar esta e criar outra. Não compartilhe com ninguém: quem tiver a chave consegue ler suas despesas e rendas{podeEscrever ? ', e também lançar, alterar e apagar' : ''}.
          </p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title="Criar chave de integração"
      subtitle="Para um programa seu, como o Jota."
      onClose={onClose}
      onSubmit={() => void criar()}
      footer={
        <>
          <button type="button" className="btn btn--secundario" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn" disabled={ocupado}>
            {ocupado ? 'Criando…' : 'Criar chave'}
          </button>
        </>
      }
    >
      <Field label="Nome" hint="Para você lembrar onde ela é usada (ex.: Jota)." error={erro}>
        {(id) => <input id={id} className="campo" autoComplete="off" maxLength={60} value={nome} aria-invalid={!!erro || undefined} onChange={(e) => setNome(e.target.value)} />}
      </Field>
      <Switch
        checked={podeEscrever}
        onChange={setPodeEscrever}
        label="Pode lançar e alterar despesas e rendas"
        hint="Desligado, a chave só lê. Ligado, o programa também cria, altera e apaga despesas e rendas (nunca investimentos, saldo ou limites). Dá para mudar depois."
      />
    </Modal>
  );
}

function ApagarTudo({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => Promise<void> }) {
  const [texto, setTexto] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const ok = texto.trim().toUpperCase() === 'APAGAR';
  return (
    <Modal
      title="Apagar todos os dados?"
      onClose={onClose}
      onSubmit={async () => {
        if (!ok || ocupado) return;
        setOcupado(true);
        await onConfirm();
        setOcupado(false);
      }}
      footer={
        <>
          <button type="button" className="btn btn--secundario" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn--perigo" disabled={!ok || ocupado}>
            {ocupado ? 'Apagando…' : 'Apagar tudo'}
          </button>
        </>
      }
    >
      <div className="texto-modal">
        <p>Isso apaga todos os meses da sua conta. Uma cópia fica em "Versões anteriores" por 30 dias, caso você mude de ideia; depois disso, some de vez.</p>
        <label className="campo-grupo">
          <span className="campo-rotulo">Digite APAGAR para confirmar</span>
          <input className="campo" autoComplete="off" value={texto} onChange={(e) => setTexto(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}
