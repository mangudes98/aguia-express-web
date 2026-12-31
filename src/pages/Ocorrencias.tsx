// Central de Ocorrências: abertas, em análise, resolvidas e histórico completo.
import { FormEvent, useEffect, useMemo, useState } from "react";
import { collection, onSnapshot, orderBy, query } from "firebase/firestore";
import { useSearchParams } from "react-router-dom";
import { Download, Plus, Printer } from "lucide-react";
import { db } from "../services/firebase/firebase";
import { useAcesso } from "../lib/acesso";
import { permite } from "../lib/permissoes";
import {
  baixarCsv, buscarPacote, Cadastros, dataHora, lerValor, moeda, paraData, Registro, semAcento, useCadastros,
} from "../lib/dados";
import * as servico from "../services/ocorrencias";
import { MODELO_ABERTO, MODELOS } from "../services/ocorrencias";
import Fotos from "../components/Fotos";

const nomeModelo = (id: unknown) => MODELOS.find((m) => m.id === id)?.titulo ?? "Sem modelo";

function situacao(o: Registro, agora: number): { texto: string; cor: string } {
  if (o.status === "ANALISE") return { texto: "Em análise", cor: "azul" };
  if (o.status === "RESOLVIDA") {
    return o.resultado === "EXTRAVIO"
      ? { texto: o.modeloId === MODELO_ABERTO ? "Pacote em aberto (débito)" : "Extravio (débito)", cor: "vermelho" }
      : { texto: "Resolvida com sucesso", cor: "verde" };
  }
  const fim = paraData(o.prazo)?.getTime();
  if (!fim) return { texto: "Aberta", cor: "amarelo" };
  if (agora >= fim) return { texto: "Aberta · vencida", cor: "vermelho" };
  const inicio = paraData(o.prazoInicio)?.getTime() ?? agora;
  return { texto: "Aberta", cor: (agora - inicio) / (fim - inicio) >= 0.6 ? "amarelo" : "verde" };
}

function restante(o: Registro, agora: number): string {
  const fim = paraData(o.prazo)?.getTime();
  if (o.status !== "OCORRENCIA" || !fim) return "";
  if (agora >= fim) return "Prazo vencido";
  const s = Math.ceil((fim - agora) / 1000);
  const d = (n: number) => String(n).padStart(2, "0");
  return `${d(Math.floor(s / 3600))}:${d(Math.floor((s % 3600) / 60))}:${d(s % 60)}`;
}

/** yyyy-MM-ddTHH:mm no horário local, para <input type="datetime-local">. */
const paraCampo = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const amanha = () => paraCampo(new Date(Date.now() + 86400000));

function useTransportadoras() {
  const [lista, setLista] = useState<Registro[]>([]);
  useEffect(() => onSnapshot(collection(db, "transportadoras"),
    (s) => setLista(s.docs.map((d): Registro => ({ id: d.id, ...d.data() })).filter((t) => t.ativo !== false)),
    () => setLista([])), []);
  return lista;
}

function NovaOcorrencia({ email, podeDebitar, codigoInicial, onFechar }: {
  email: string; podeDebitar: boolean; codigoInicial: string; onFechar: (msg?: string) => void;
}) {
  const cadastros = useCadastros();
  const transportadoras = useTransportadoras();
  const [codigo, setCodigo] = useState(codigoInicial);
  const [pacote, setPacote] = useState<Registro | null>(null);
  const [modelo, setModelo] = useState("");
  const [motivo, setMotivo] = useState("");
  const [instrucoes, setInstrucoes] = useState("");
  const [prazo, setPrazo] = useState(amanha);
  const [valor, setValor] = useState("");
  const [transportadora, setTransportadora] = useState("");
  const [fotos, setFotos] = useState<File[]>([]);
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const aberto = modelo === MODELO_ABERTO;

  async function localizar(e: FormEvent) {
    e.preventDefault();
    if (!codigo.trim()) return;
    setOcupado(true); setErro(""); setPacote(null);
    try {
      const p = await buscarPacote(codigo);
      if (!p) setErro("Código não encontrado no sistema.");
      else if (p.ocorrenciaAberta === true) setErro("Este pacote já possui uma ocorrência em aberto.");
      else if (!p.usuario) setErro("O pacote não tem entregador responsável.");
      else setPacote(p);
    } catch (x) { setErro((x as Error).message); } finally { setOcupado(false); }
  }

  function escolher(id: string) {
    const m = MODELOS.find((x) => x.id === id);
    const atual = MODELOS.find((x) => x.id === modelo);
    const editado = (motivo.trim() && motivo !== atual?.motivo) || (instrucoes.trim() && instrucoes !== atual?.instrucoes);
    if (m && editado && !window.confirm("Substituir o motivo e as instruções digitados?")) return;
    setModelo(id);
    if (m) { setMotivo(m.motivo); setInstrucoes(m.instrucoes); }
  }

  async function salvar() {
    if (!pacote || ocupado) return;
    setErro("");
    const v = lerValor(valor);
    if (Number.isNaN(v)) return setErro("Informe um valor válido.");
    if (!motivo.trim() || !instrucoes.trim()) return setErro("Preencha o motivo e as instruções.");
    if (aberto && !window.confirm(`Aplicar agora o débito de ${moeda(v)} ao entregador?`)) return;
    setOcupado(true);
    try {
      const base = { pacote, motivo, instrucoes, valor: v, fotos, email };
      if (aberto) await servico.registrarPacoteEmAberto({ ...base, transportadoraId: transportadora });
      else await servico.abrirOcorrencia({ ...base, modeloId: modelo, prazo: new Date(prazo) });
      onFechar(aberto ? "Débito de pacote em aberto lançado." : "Ocorrência aberta.");
    } catch (x) { setErro((x as Error).message); setOcupado(false); }
  }

  return (
    <div className="ag-fundo">
      <div className="ag-modal">
        <div className="ag-linha" style={{ justifyContent: "space-between" }}>
          <h2>Nova ocorrência</h2>
          <button className="ag-btn" disabled={ocupado} onClick={() => onFechar()}>Fechar</button>
        </div>
        <form className="ag-linha" onSubmit={localizar}>
          <input autoFocus style={{ flex: 1 }} value={codigo} onChange={(e) => { setCodigo(e.target.value); setPacote(null); }} placeholder="Bipe ou digite o código do pacote" />
          <button className="ag-btn" disabled={ocupado}>Localizar</button>
        </form>
        {erro && <div className="ag-aviso erro">{erro}</div>}
        {pacote && <>
          <div className="ag-linha">
            <strong>{String(pacote.codigo || pacote.id)}</strong>
            <span className="ag-selo empresa">{cadastros.empresaDe(pacote)}</span>
            <span className="ag-selo">{String(pacote.status || "—")}</span>
            <span>Entregador: {cadastros.nomeDe(pacote.usuario)}</span>
          </div>
          <label className="ag-campo">Modelo
            <select value={modelo} onChange={(e) => escolher(e.target.value)}>
              <option value="">Personalizada</option>
              {MODELOS.filter((m) => podeDebitar || m.id !== MODELO_ABERTO).map((m) => <option key={m.id} value={m.id}>{m.titulo}</option>)}
            </select>
          </label>
          <label className="ag-campo">Motivo<input value={motivo} onChange={(e) => setMotivo(e.target.value)} /></label>
          <label className="ag-campo">Instruções ao entregador<textarea rows={8} value={instrucoes} onChange={(e) => setInstrucoes(e.target.value)} /></label>
          <div className="ag-grid">
            <label className="ag-campo">Valor do pacote (R$)<input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} /></label>
            {aberto ? (
              <label className="ag-campo">Transportadora
                <select value={transportadora} onChange={(e) => setTransportadora(e.target.value)}>
                  <option value="">Selecione</option>
                  {transportadoras.map((t) => <option key={t.id} value={t.id}>{String(t.nome || t.id)}</option>)}
                </select>
              </label>
            ) : (
              <label className="ag-campo">Prazo<input type="datetime-local" value={prazo} onChange={(e) => setPrazo(e.target.value)} /></label>
            )}
          </div>
          <Fotos fotos={fotos} onChange={setFotos} />
          <button className="ag-btn primario" disabled={ocupado} onClick={() => void salvar()}>
            {ocupado ? "Salvando…" : aberto ? "Aplicar débito" : "Abrir ocorrência"}
          </button>
        </>}
      </div>
    </div>
  );
}

function Miniaturas({ titulo, urls }: { titulo: string; urls: unknown }) {
  const lista = Array.isArray(urls) ? urls.filter((u): u is string => typeof u === "string") : [];
  return (
    <div className="ag-secao">
      <h3>{titulo}</h3>
      {!lista.length ? <p>Nenhuma foto anexada.</p> : (
        <div className="ag-miniaturas">
          {lista.map((u) => <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt={titulo} loading="lazy" /></a>)}
        </div>
      )}
    </div>
  );
}

function linhaDoTempo(o: Registro, c: Cadastros) {
  const eventos: { quando: Date; texto: string; quem: string }[] = [];
  const add = (quando: unknown, texto: string, quem: unknown) => {
    const d = paraData(quando);
    if (d) eventos.push({ quando: d, texto, quem: quem ? c.nomeDe(quem) : "" });
  };
  add(o.criadoEm, "Ocorrência aberta", o.criadoPor);
  add(o.atualizadoEm, "Última atualização", o.editadaPor);
  add(o.concluidaPeloEntregadorEm, "Entregador enviou para análise", o.concluidaPeloEntregadorPor || o.usuario);
  (Array.isArray(o.historicoPrazos) ? o.historicoPrazos : []).forEach((h: any) =>
    add(h.data, `Reaberta: novo prazo ${dataHora(h.novoPrazo)} (anterior ${dataHora(h.prazoAnterior)})`, h.usuario));
  add(o.devolucaoNaBaseEm, "Devolução recebida na base", o.devolucaoNaBasePor);
  add(o.resolvidaEm, o.resultado === "EXTRAVIO" ? "Encerrada com débito" : "Resolvida com sucesso", o.resolvidaPor);
  return eventos.sort((a, b) => a.quando.getTime() - b.quando.getTime());
}

function Detalhe({ o, agora, cadastros, email, podeDebitar, onFechar }: {
  o: Registro; agora: number; cadastros: Cadastros; email: string; podeDebitar: boolean; onFechar: () => void;
}) {
  const transportadoras = useTransportadoras();
  const [acao, setAcao] = useState<"" | "editar" | "reabrir" | "extravio">("");
  const [motivo, setMotivo] = useState("");
  const [instrucoes, setInstrucoes] = useState("");
  const [prazo, setPrazo] = useState(amanha);
  const [valor, setValor] = useState("");
  const [data, setData] = useState(() => paraCampo(new Date()).slice(0, 10));
  const [transportadora, setTransportadora] = useState("");
  const [obs, setObs] = useState("");
  const [fotos, setFotos] = useState<File[]>([]);
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<{ texto: string; erro?: boolean } | null>(null);

  const aberta = o.status === "OCORRENCIA";
  const analise = o.status === "ANALISE";
  const vencida = aberta && (paraData(o.prazo)?.getTime() ?? Infinity) <= agora;
  const devolucaoPendente = o.modeloId === "devolucao" && o.devolucaoNaBase !== true;
  const original = (o.comprovanteOriginal ?? {}) as Record<string, any>;
  const s = situacao(o, agora);

  async function executar(f: () => Promise<unknown>, sucesso: string) {
    if (ocupado) return;
    setOcupado(true); setAviso(null);
    try { await f(); setAviso({ texto: sucesso }); setAcao(""); setFotos([]); }
    catch (x) { setAviso({ texto: (x as Error).message, erro: true }); }
    finally { setOcupado(false); }
  }

  function abrirAcao(a: typeof acao) {
    setAviso(null); setFotos([]); setAcao(a);
    setValor(typeof o.valorPacote === "number" ? String(o.valorPacote).replace(".", ",") : "");
    setMotivo(String(o.motivo ?? "")); setInstrucoes(String(o.instrucoesEntregador ?? ""));
    setPrazo(a === "editar" && paraData(o.prazo) ? paraCampo(paraData(o.prazo)!) : amanha());
  }

  function resumo() {
    const linhas = [
      o.resultado === "EXTRAVIO" ? "📋 COMPROVANTE DE DÉBITO / EXTRAVIO" : "📋 COMPROVANTE DE OCORRÊNCIA",
      `🔎 QR: ${o.codigo}`, `🏢 Empresa: ${cadastros.empresaDe(o)}`, `🚚 Entregador: ${o.usuarioNome || cadastros.nomeDe(o.usuario)}`,
      `📌 Situação: ${s.texto}`, `📝 Motivo: ${o.motivo ?? "—"}`, `💰 Valor do pacote: ${moeda(o.valorPacote)}`,
      ...(o.extravio ? [`💸 Desconto: ${moeda(o.extravio.valor)} em ${dataHora(o.extravio.data)} (${o.extravio.transportadoraNome})`] : []),
      `💬 Resposta: ${o.observacaoResolucao ?? "—"}`, "", "🦅 Equipe Águia Express",
    ];
    void navigator.clipboard.writeText(linhas.join("\n"))
      .then(() => setAviso({ texto: "Comprovante copiado. Cole no WhatsApp." }))
      .catch(() => setAviso({ texto: "Não foi possível copiar.", erro: true }));
  }

  const resposta = (novo: string, antigo: string) => String(o[novo] || o[antigo] || "—");

  return (
    <div className="ag-fundo" onClick={onFechar}>
      <div className="ag-modal" onClick={(e) => e.stopPropagation()}>
        <div className="ag-linha" style={{ justifyContent: "space-between" }}>
          <div className="ag-linha">
            <h2>{String(o.codigo || o.id)}</h2>
            <span className={`ag-selo ${s.cor}`}>{s.texto}</span>
            <strong>{restante(o, agora)}</strong>
          </div>
          <div className="ag-linha">
            <button className="ag-btn" onClick={resumo}>Copiar comprovante</button>
            <button className="ag-btn" onClick={() => window.print()}><Printer size={14} /> Imprimir</button>
            <button className="ag-btn" onClick={onFechar}>Fechar</button>
          </div>
        </div>
        {aviso && <div className={`ag-aviso ${aviso.erro ? "erro" : ""}`}>{aviso.texto}</div>}

        <dl className="ag-dl">
          <dt>Empresa</dt><dd>{cadastros.empresaDe(o)}</dd>
          <dt>Entregador</dt><dd>{String(o.usuarioNome || cadastros.nomeDe(o.usuario))}</dd>
          <dt>Modelo</dt><dd>{nomeModelo(o.modeloId)}</dd>
          <dt>Tipo</dt><dd>{String(o.tipo || "—")}</dd>
          {o.modeloId !== MODELO_ABERTO && <><dt>Prazo</dt><dd>{dataHora(o.prazo)} (ciclo {o.cicloPrazo ?? 1})</dd></>}
          <dt>Valor do pacote</dt><dd>{moeda(o.valorPacote)}</dd>
          <dt>Motivo</dt><dd>{String(o.motivo || "—")}</dd>
          <dt>O que fazer</dt><dd>{String(o.instrucoesEntregador || "—")}</dd>
          {o.extravio && <>
            <dt>Desconto</dt><dd>{moeda(o.extravio.valor)} · {dataHora(o.extravio.data)}</dd>
            <dt>Transportadora</dt><dd>{String(o.extravio.transportadoraNome || "—")}</dd>
            <dt>Observação do débito</dt><dd>{String(o.extravio.observacao || "—")}</dd>
          </>}
        </dl>

        {(analise || o.concluidaPeloEntregadorEm) && (
          <div className="ag-secao">
            <h3>Resposta do entregador</h3>
            <dl className="ag-dl">
              <dt>Resultado</dt><dd>{o.resultadoResolucao === "CORRIGIDA" ? (o.modeloId === "devolucao" ? "Pacote localizado; aguarda registro na base" : "Problema corrigido")
                : o.resultadoResolucao === "NAO_CORRIGIDA" ? "Não foi possível corrigir" : "Resposta enviada"}</dd>
              <dt>Pessoa contatada</dt><dd>{resposta("nomePessoaContatadaResolucao", "nomeRecebedorResolucao")}</dd>
              <dt>Telefone</dt><dd>{resposta("telefonePessoaContatadaResolucao", "contatoRecebedorResolucao")}</dd>
              <dt>Documento</dt><dd>{resposta("documentoPessoaContatadaResolucao", "documentoRecebedorResolucao")}</dd>
              <dt>Enviada em</dt><dd>{dataHora(o.concluidaPeloEntregadorEm)}</dd>
              <dt>Observação</dt><dd>{String(o.observacaoResolucao || "—")}</dd>
            </dl>
          </div>
        )}

        <div className="ag-secao">
          <h3>Comprovante original</h3>
          <dl className="ag-dl">
            <dt>Status</dt><dd>{String(original.status || "—")}</dd>
            <dt>Recebedor</dt><dd>{String(original.nomeRecebedor || "—")}</dd>
            <dt>Documento</dt><dd>{String(original.documentoRecebedor || "—")}</dd>
            <dt>Data</dt><dd>{dataHora(original.data)}</dd>
            <dt>Endereço</dt><dd>{[original.rua, original.numero, original.bairro, original.cep, original.cidade].filter(Boolean).join(", ") || "—"}</dd>
            <dt>Observação</dt><dd>{String(original.observacao || "—")}</dd>
          </dl>
        </div>
        <Miniaturas titulo="Fotos do comprovante original" urls={original.fotos} />
        <Miniaturas titulo={o.modeloId === MODELO_ABERTO ? "Etiqueta do pacote" : "Fotos da abertura"} urls={o.fotosAbertura} />
        <Miniaturas titulo="Fotos do Operacional" urls={o.fotosOperacional} />
        <Miniaturas titulo="Evidências do entregador" urls={o.fotosResolucao} />

        <div className="ag-secao">
          <h3>Histórico</h3>
          <ul className="ag-linha-tempo">
            {linhaDoTempo(o, cadastros).map((e, i) => <li key={i}>{e.texto}<small>{dataHora(e.quando)}{e.quem && ` · ${e.quem}`}</small></li>)}
          </ul>
        </div>

        {(aberta || analise) && (
          <div className="ag-secao">
            <h3>Ações</h3>
            {devolucaoPendente && <p>Devolução: só pode ser resolvida depois de receber o pacote em Devoluções.</p>}
            <div className="ag-linha">
              {!devolucaoPendente && <button className="ag-btn primario" disabled={ocupado} onClick={() => {
                if (window.confirm("Marcar esta ocorrência como resolvida?")) void executar(() => servico.aprovar(o, email), "Ocorrência resolvida.");
              }}>{analise ? "Aprovar e resolver" : "Marcar como resolvida"}</button>}
              {aberta && <button className="ag-btn" onClick={() => abrirAcao("editar")}>Editar</button>}
              {(analise || vencida) && <button className="ag-btn" onClick={() => abrirAcao("reabrir")}>Reabrir / novo prazo</button>}
              {podeDebitar && <button className="ag-btn perigo" onClick={() => abrirAcao("extravio")}>Extravio com débito</button>}
              {aberta && <button className="ag-btn perigo" disabled={ocupado} onClick={() => {
                if (window.confirm("Apagar a ocorrência? O pacote não é apagado e nenhum débito é lançado. Não dá para desfazer.")) {
                  void executar(() => servico.apagar(o.id, email), "Ocorrência apagada.");
                }
              }}>Apagar</button>}
            </div>

            {acao === "editar" && <div className="ag" style={{ marginTop: 12 }}>
              <label className="ag-campo">Motivo<input value={motivo} onChange={(e) => setMotivo(e.target.value)} /></label>
              <label className="ag-campo">Instruções<textarea rows={6} value={instrucoes} onChange={(e) => setInstrucoes(e.target.value)} /></label>
              <div className="ag-grid">
                <label className="ag-campo">Prazo<input type="datetime-local" value={prazo} onChange={(e) => setPrazo(e.target.value)} /></label>
                <label className="ag-campo">Valor (R$)<input value={valor} onChange={(e) => setValor(e.target.value)} /></label>
              </div>
              <Fotos fotos={fotos} onChange={setFotos} />
              <button className="ag-btn primario" disabled={ocupado} onClick={() => {
                const v = lerValor(valor);
                if (Number.isNaN(v)) return setAviso({ texto: "Informe um valor válido.", erro: true });
                void executar(() => servico.editar({ id: o.id, motivo, instrucoes, prazo: new Date(prazo), valor: v, fotos, email }), "Ocorrência atualizada.");
              }}>Salvar alterações</button>
            </div>}

            {acao === "reabrir" && <div className="ag-linha" style={{ marginTop: 12 }}>
              <label className="ag-campo">Novo prazo<input type="datetime-local" value={prazo} onChange={(e) => setPrazo(e.target.value)} /></label>
              <button className="ag-btn primario" disabled={ocupado} onClick={() => void executar(() => servico.reabrir(o.id, new Date(prazo), email), "Ocorrência reaberta.")}>Confirmar</button>
            </div>}

            {acao === "extravio" && <div className="ag" style={{ marginTop: 12 }}>
              <div className="ag-grid">
                <label className="ag-campo">Valor do débito (R$)<input value={valor} onChange={(e) => setValor(e.target.value)} /></label>
                <label className="ag-campo">Data do débito<input type="date" value={data} onChange={(e) => setData(e.target.value)} /></label>
                <label className="ag-campo">Transportadora<select value={transportadora} onChange={(e) => setTransportadora(e.target.value)}>
                  <option value="">Selecione</option>
                  {transportadoras.map((t) => <option key={t.id} value={t.id}>{String(t.nome || t.id)}</option>)}
                </select></label>
              </div>
              <label className="ag-campo">Observação<input value={obs} onChange={(e) => setObs(e.target.value)} /></label>
              <button className="ag-btn perigo" disabled={ocupado} onClick={() => {
                const v = lerValor(valor);
                if (!v) return setAviso({ texto: "Informe um valor maior que zero.", erro: true });
                if (window.confirm(`Lançar débito de ${moeda(v)} e encerrar como extravio?`)) {
                  void executar(() => servico.lancarExtravio({ id: o.id, valor: v, data: new Date(`${data}T12:00:00`), transportadoraId: transportadora, observacao: obs, email }), "Extravio registrado.");
                }
              }}>Aplicar débito</button>
            </div>}

            {!acao && <div style={{ marginTop: 12 }}>
              <Fotos fotos={fotos} onChange={setFotos} />
              {fotos.length > 0 && <button className="ag-btn primario" disabled={ocupado} style={{ marginTop: 8 }}
                onClick={() => void executar(() => servico.anexarFotos(o.id, fotos), "Fotos anexadas.")}>Enviar fotos</button>}
            </div>}
          </div>
        )}
      </div>
    </div>
  );
}

const ABAS = [
  ["OCORRENCIA", "Abertas"], ["ANALISE", "Em análise"], ["RESOLVIDA", "Resolvidas"], ["TODAS", "Histórico completo"],
] as const;

export default function Ocorrencias() {
  const { perfil, admin } = useAcesso();
  const cadastros = useCadastros();
  const [params] = useSearchParams();
  const podeDebitar = admin || permite(perfil?.permissoes ?? {}, "financeiro", "administrar");

  const [lista, setLista] = useState<Registro[] | null>(null);
  const [erro, setErro] = useState("");
  const [agora, setAgora] = useState(Date.now());
  const [aba, setAba] = useState<(typeof ABAS)[number][0]>("OCORRENCIA");
  const [busca, setBusca] = useState(params.get("codigo") ?? "");
  const [entregador, setEntregador] = useState("");
  const [empresa, setEmpresa] = useState("");
  const [modelo, setModelo] = useState("");
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [soVencidas, setSoVencidas] = useState(false);
  const [aberta, setAberta] = useState<string | null>(null);
  const [nova, setNova] = useState(false);
  const [aviso, setAviso] = useState("");

  useEffect(() => onSnapshot(query(collection(db, "ocorrencias"), orderBy("criadoEm", "desc")),
    (s) => setLista(s.docs.map((d) => ({ id: d.id, ...d.data() }))),
    () => setErro("Não foi possível carregar as ocorrências. Confira seu acesso.")), []);
  useEffect(() => { const t = setInterval(() => setAgora(Date.now()), 1000); return () => clearInterval(t); }, []);

  const todas = lista ?? [];
  const nomeEntregador = (o: Registro) => String(o.usuarioNome || cadastros.nomeDe(o.usuario));
  const vencida = (o: Registro) => o.status === "OCORRENCIA" && (paraData(o.prazo)?.getTime() ?? Infinity) <= agora;

  const filtradas = useMemo(() => {
    const t = semAcento(busca.trim());
    return todas.filter((o) => {
      const d = paraData(o.criadoEm);
      if (entregador && nomeEntregador(o) !== entregador) return false;
      if (empresa && cadastros.empresaDe(o) !== empresa) return false;
      if (modelo && String(o.modeloId ?? "") !== modelo) return false;
      if (de && (!d || d < new Date(`${de}T00:00:00`))) return false;
      if (ate && (!d || d > new Date(`${ate}T23:59:59`))) return false;
      const texto = semAcento(`${o.codigo} ${nomeEntregador(o)} ${o.usuario} ${cadastros.empresaDe(o)} ${o.motivo}`);
      return !t || t.split(/\s+/).every((p) => texto.includes(p));
    });
  }, [lista, busca, entregador, empresa, modelo, de, ate, cadastros]);

  const visiveis = filtradas
    .filter((o) => (aba === "TODAS" || o.status === aba) && (!soVencidas || vencida(o)))
    .sort((a, b) => aba === "OCORRENCIA"
      ? (paraData(a.prazo)?.getTime() ?? Infinity) - (paraData(b.prazo)?.getTime() ?? Infinity) : 0);

  const kpis = [
    { id: "OCORRENCIA" as const, rotulo: "Abertas", n: filtradas.filter((o) => o.status === "OCORRENCIA").length },
    { id: "VENCIDAS" as const, rotulo: "Prazo vencido", n: filtradas.filter(vencida).length },
    { id: "ANALISE" as const, rotulo: "Aguardando análise", n: filtradas.filter((o) => o.status === "ANALISE").length },
    { id: "RESOLVIDA" as const, rotulo: "Resolvidas", n: filtradas.filter((o) => o.status === "RESOLVIDA").length },
  ];
  const descontos = filtradas.reduce((t, o) => t + (o.resultado === "EXTRAVIO" ? Number(o.extravio?.valor) || 0 : 0), 0);
  const selecionada = todas.find((o) => o.id === aberta);

  return (
    <div className="ag">
      <div className="ag-linha" style={{ justifyContent: "space-between" }}>
        <div><h1>Ocorrências</h1><p>Acompanhamento e histórico completo · descontos no filtro: <strong>{moeda(descontos)}</strong></p></div>
        <button className="ag-btn primario" onClick={() => { setAviso(""); setNova(true); }}><Plus size={15} /> Nova ocorrência</button>
      </div>
      {aviso && <div className="ag-aviso">{aviso}</div>}

      <div className="ag-grid">
        {kpis.map((k) => (
          <button key={k.id} className={`ag-kpi ${(k.id === "VENCIDAS" ? soVencidas : !soVencidas && aba === k.id) ? "ativo" : ""}`}
            onClick={() => { setSoVencidas(k.id === "VENCIDAS"); setAba(k.id === "VENCIDAS" ? "OCORRENCIA" : k.id); }}>
            <b>{k.n}</b><span>{k.rotulo}</span>
          </button>
        ))}
      </div>

      <div className="ag-linha">
        {ABAS.map(([id, rotulo]) => (
          <button key={id} className={`ag-btn ${aba === id && !soVencidas ? "ativo" : ""}`} onClick={() => { setAba(id); setSoVencidas(false); }}>{rotulo}</button>
        ))}
      </div>

      <div className="ag-card">
        <div className="ag-linha" style={{ marginBottom: 12 }}>
          <input style={{ flex: 1, minWidth: 200 }} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Código, entregador, empresa ou motivo" />
          <select value={entregador} onChange={(e) => setEntregador(e.target.value)}>
            <option value="">Todos os entregadores</option>
            {[...new Set(todas.map(nomeEntregador))].sort().map((x) => <option key={x}>{x}</option>)}
          </select>
          <select value={empresa} onChange={(e) => setEmpresa(e.target.value)}>
            <option value="">Todas as empresas</option>
            {[...new Set(todas.map(cadastros.empresaDe))].sort().map((x) => <option key={x}>{x}</option>)}
          </select>
          <select value={modelo} onChange={(e) => setModelo(e.target.value)}>
            <option value="">Todos os modelos</option>
            {MODELOS.map((m) => <option key={m.id} value={m.id}>{m.titulo}</option>)}
          </select>
          <input type="date" value={de} onChange={(e) => setDe(e.target.value)} aria-label="Aberta a partir de" />
          <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} aria-label="Aberta até" />
          <button className="ag-btn" disabled={!visiveis.length} onClick={() => baixarCsv("ocorrencias.csv", [
            ["Código", "Empresa", "Entregador", "Modelo", "Situação", "Aberta em", "Prazo", "Resolvida em", "Valor do pacote", "Desconto", "Motivo"],
            ...visiveis.map((o) => [o.codigo, cadastros.empresaDe(o), nomeEntregador(o), nomeModelo(o.modeloId), situacao(o, agora).texto,
              dataHora(o.criadoEm), dataHora(o.prazo), dataHora(o.resolvidaEm), o.valorPacote ?? "", o.extravio?.valor ?? "", o.motivo]),
          ])}><Download size={15} /> Planilha</button>
        </div>
        {erro ? <div className="ag-aviso erro">{erro}</div>
          : lista === null ? <div className="ag-vazio">Carregando…</div>
          : !visiveis.length ? <div className="ag-vazio">Nenhuma ocorrência nesta lista.</div> : (
          <div className="ag-scroll">
            <table className="ag-tabela">
              <thead><tr><th>Código</th><th>Empresa</th><th>Entregador</th><th>Modelo</th><th>Situação</th><th>Aberta em</th><th>Prazo</th><th>Valor</th><th></th></tr></thead>
              <tbody>
                {visiveis.map((o) => {
                  const s = situacao(o, agora);
                  return (
                    <tr key={o.id}>
                      <td><strong>{String(o.codigo || o.id)}</strong></td>
                      <td><span className="ag-selo empresa">{cadastros.empresaDe(o)}</span></td>
                      <td>{nomeEntregador(o)}</td>
                      <td>{nomeModelo(o.modeloId)}</td>
                      <td><span className={`ag-selo ${s.cor}`}>{s.texto}</span></td>
                      <td>{dataHora(o.criadoEm)}</td>
                      <td>{o.modeloId === MODELO_ABERTO ? "Sem prazo" : <>{dataHora(o.prazo)}<br /><strong>{restante(o, agora)}</strong></>}</td>
                      <td>{moeda(o.valorPacote)}</td>
                      <td><button className="ag-btn" onClick={() => setAberta(o.id)}>Abrir</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selecionada && perfil && <Detalhe key={selecionada.id} o={selecionada} agora={agora} cadastros={cadastros} email={perfil.email} podeDebitar={podeDebitar} onFechar={() => setAberta(null)} />}
      {nova && perfil && <NovaOcorrencia email={perfil.email} podeDebitar={podeDebitar} codigoInicial="" onFechar={(msg) => { setNova(false); setAviso(msg ?? ""); }} />}
    </div>
  );
}
