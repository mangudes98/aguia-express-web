// Setor de Devolução da base: recebe devoluções com as mesmas regras do app.
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  arrayUnion, collection, doc, getDoc, increment, onSnapshot, query, runTransaction, Timestamp, updateDoc, where,
} from "firebase/firestore";
import { Download, Printer } from "lucide-react";
import { db } from "../services/firebase/firebase";
import { useAcesso } from "../lib/acesso";
import { conteudoQr } from "../lib/qr";
import { permite } from "../lib/permissoes";
import {
  baixarCsv, buscarPacote, dataHora, enderecoDe, enviarArquivo, paraData, Registro, semAcento, useCadastros, Cadastros,
} from "../lib/dados";
import Fotos from "../components/Fotos";
import { DadosDevolucao, EtiquetaDevolucao, useImpressao } from "../components/etiqueta/Etiquetas";

type Aba = "PENDENTE" | "BASE" | "CLIENTE";

async function registrarDevolucao(opts: {
  pacote: Registro; local: "BASE" | "CLIENTE"; nome: string; observacao: string; fotos: File[]; email: string;
}) {
  const { pacote, local, email } = opts;
  if (!opts.fotos.length) throw new Error("Tire ou anexe uma foto antes de finalizar.");
  const ref = doc(db, "controle_codigos", pacote.id);
  const codigo = String(pacote.codigo || pacote.id).replace(/\//g, "_");
  // Mesmo caminho do app, para as regras do Storage valerem igual.
  const url = await enviarArquivo(`devolucoes/${codigo}.jpg`, opts.fotos[0]);
  const agora = Timestamp.now();
  let entregadorComGanho = "";

  await runTransaction(db, async (tx) => {
    const atual = (await tx.get(ref)).data();
    if (!atual) throw new Error("O pacote não foi encontrado.");
    if (atual.status === "DEVOLVIDO" && local === "BASE" && String(atual.localDevolucao ?? "BASE") === "BASE") {
      throw new Error("Este pacote já possui uma devolução registrada na base.");
    }
    const ocorrenciaId = String(atual.ocorrenciaId ?? "").trim();
    const ocRef = local === "BASE" && ocorrenciaId ? doc(db, "ocorrencias", ocorrenciaId) : null;
    const oc = ocRef ? (await tx.get(ocRef)).data() : undefined;
    const fecha = !!ocRef && oc?.modeloId === "devolucao" && oc.devolucaoNaBase !== true;
    const ativa = oc?.status === "OCORRENCIA" || oc?.status === "ANALISE";
    entregadorComGanho = atual.status === "ENTREGUE" && atual.usuario ? String(atual.usuario) : "";

    tx.update(ref, {
      status: "DEVOLVIDO",
      usuario: null,
      usuarioAnterior: atual.usuario ?? null,
      usuarioAcao: email,
      nome: opts.nome.trim(),
      nomeDevolvedor: email,
      observacao: opts.observacao.trim(),
      fotoUrl: url,
      fotoDevolucao: url,
      data: agora,
      dataDevolucao: agora,
      historico: arrayUnion(
        { status: "DEVOLVIDO", dataHora: agora, usuario: email },
        ...(fecha && ativa ? [{ status: "OCORRENCIA_RESOLVIDA", dataHora: agora, ocorrenciaId, usuario: email }] : []),
      ),
      devolvido: true,
      localDevolucao: local,
      ...(fecha && ativa
        ? { ocorrenciaAberta: false, statusOcorrencia: "RESOLVIDA", resultadoOcorrencia: "SUCESSO", ocorrenciaResolvidaEm: agora }
        : {}),
    });
    if (fecha) {
      tx.update(ocRef!, {
        devolucaoNaBase: true,
        devolucaoNaBaseEm: agora,
        devolucaoNaBasePor: email,
        ...(ativa
          ? { status: "RESOLVIDA", resultado: "SUCESSO", resolvidaEm: agora, resolvidaPor: email, aviso70Pendente: false, avisoVencidoPendente: false }
          : {}),
      });
    }
  });

  // Mesma regra do app: pacote que estava ENTREGUE desconta 1 do contador.
  if (entregadorComGanho) {
    try {
      await updateDoc(doc(db, "usuarios", entregadorComGanho), { ganhos: increment(-1) });
    } catch (e) {
      console.error("Devolução salva, mas o contador do entregador não foi ajustado:", e);
      return "Devolução registrada. Atenção: não foi possível ajustar o contador do entregador.";
    }
  }
  return "Devolução registrada com sucesso.";
}

function dadosEtiqueta(p: Registro, c: Cadastros): DadosDevolucao {
  const codigo = String(p.codigo || p.id);
  return {
    codigo,
    qr: conteudoQr(p.raw, codigo),
    empresa: c.empresaDe(p),
    tipo: String(p.tipo || "—").replace(/_/g, " "),
    recebidoPor: c.nomeDe(p.usuarioAcao || p.nomeDevolvedor),
    endereco: c.enderecoEmpresaDe(p),
    destinatario: c.empresaDe(p),
    observacao: String(p.observacao || ""),
  };
}

export default function Devolucoes() {
  const { perfil, admin } = useAcesso();
  const cadastros = useCadastros();
  const { imprimir, areaImpressao } = useImpressao();
  const podeCliente = admin || permite(perfil?.permissoes ?? {}, "devolucao", "administrar");

  const [aba, setAba] = useState<Aba>("BASE");
  const [devolvidos, setDevolvidos] = useState<Registro[] | null>(null);
  const [pendentes, setPendentes] = useState<Registro[] | null>(null);
  const [erroLista, setErroLista] = useState("");
  const [busca, setBusca] = useState("");
  const [empresa, setEmpresa] = useState("");
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [detalhe, setDetalhe] = useState<Registro | null>(null);

  const [codigo, setCodigo] = useState("");
  const [local, setLocal] = useState<"BASE" | "CLIENTE">("BASE");
  const [pacote, setPacote] = useState<Registro | null>(null);
  const [nome, setNome] = useState("");
  const [observacao, setObservacao] = useState("");
  const [fotos, setFotos] = useState<File[]>([]);
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState<{ texto: string; erro?: boolean } | null>(null);
  const [imprimindoId, setImprimindoId] = useState<string | null>(null);
  const codigoInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (pacote || local !== "BASE") return;
    const foco = window.setTimeout(() => codigoInput.current?.focus(), 80);
    return () => window.clearTimeout(foco);
  }, [local, pacote]);

  useEffect(() => {
    const falha = () => setErroLista("Não foi possível carregar as devoluções. Confira seu acesso.");
    const a = onSnapshot(query(collection(db, "controle_codigos"), where("status", "==", "DEVOLVIDO")),
      (s) => setDevolvidos(s.docs.map((d) => ({ id: d.id, ...d.data() }))), falha);
    const b = onSnapshot(query(collection(db, "ocorrencias"), where("modeloId", "==", "devolucao")),
      (s) => setPendentes(
        s.docs.map((d): Registro => ({ id: d.id, ...d.data() })).filter((o) =>
          o.devolucaoNaBase !== true && (o.status === "OCORRENCIA" || o.status === "ANALISE")),
      ), falha);
    return () => { a(); b(); };
  }, []);

  const porAba = useMemo(() => ({
    PENDENTE: pendentes ?? [],
    BASE: (devolvidos ?? []).filter((p) => String(p.localDevolucao ?? "BASE").toUpperCase() === "BASE"),
    CLIENTE: (devolvidos ?? []).filter((p) => String(p.localDevolucao ?? "").toUpperCase() === "CLIENTE"),
  }), [devolvidos, pendentes]);

  const dataDe = (p: Registro) => paraData(aba === "PENDENTE" ? p.criadoEm : p.dataDevolucao ?? p.data);
  const quem = (p: Registro) => cadastros.nomeDe(aba === "PENDENTE" ? p.usuario : p.usuarioAcao || p.nomeDevolvedor);
  const empresas = [...new Set(porAba[aba].map(cadastros.empresaDe))].sort();
  const texto = semAcento(busca.trim());
  const lista = porAba[aba]
    .filter((p) => {
      const d = dataDe(p);
      if (empresa && cadastros.empresaDe(p) !== empresa) return false;
      if (de && (!d || d < new Date(`${de}T00:00:00`))) return false;
      if (ate && (!d || d > new Date(`${ate}T23:59:59`))) return false;
      return !texto || semAcento([p.codigo, p.id, cadastros.empresaDe(p), quem(p), cadastros.nomeDe(p.usuarioAnterior), p.nome, enderecoDe(p)].join(" ")).includes(texto);
    })
    .sort((a, b) => (dataDe(b)?.getTime() ?? 0) - (dataDe(a)?.getTime() ?? 0));
  const selecionados = aba === "BASE" ? lista.filter((p) => marcados.has(p.id)) : [];
  const selecaoSemEndereco = selecionados.filter((p) => !cadastros.enderecoEmpresaDe(p));

  function trocarAba(a: Aba) { setAba(a); setEmpresa(""); setMarcados(new Set()); }

  async function localizar(e: FormEvent) {
    e.preventDefault();
    if (!codigo.trim()) return;
    setOcupado(true); setAviso(null); setPacote(null);
    try {
      const p = await buscarPacote(codigo);
      if (!p) setAviso({ texto: "Código não encontrado no sistema.", erro: true });
      else if (p.status === "DEVOLVIDO" && local === "BASE" && String(p.localDevolucao ?? "BASE") === "BASE") {
        setAviso({ texto: "Este pacote já possui uma devolução registrada na base.", erro: true });
        setDetalhe(p);
      } else { setPacote(p); setNome(""); setObservacao(""); setFotos([]); }
      setCodigo("");
    } catch (erro) {
      setAviso({ texto: `Erro ao consultar: ${(erro as Error).message}`, erro: true });
    } finally { setOcupado(false); }
  }

  async function confirmar() {
    if (!pacote || !perfil || ocupado) return;
    if (local === "CLIENTE" && !podeCliente) {
      setAviso({ texto: "Você não tem permissão para registrar devolução no cliente.", erro: true });
      return;
    }
    setOcupado(true); setAviso(null);
    try {
      const msg = await registrarDevolucao({ pacote, local, nome, observacao, fotos, email: perfil.email });
      setAviso({ texto: msg });
      setPacote(null);
      trocarAba(local);
    } catch (erro) {
      setAviso({ texto: (erro as Error).message, erro: true });
    } finally { setOcupado(false); }
  }

  const etiquetas = (l: Registro[]) => imprimir(l.map((p) => <EtiquetaDevolucao key={p.id} d={dadosEtiqueta(p, cadastros)} />));

  async function imprimirLinha(p: Registro) {
    if (imprimindoId) return;
    setImprimindoId(p.id);
    setAviso(null);
    try {
      let pacoteEtiqueta: Registro | null = p;
      if (aba === "PENDENTE") {
        const packageId = String(p.packageDocumentId || p.pacoteId || "").trim();
        if (packageId) {
          const pacoteSnap = await getDoc(doc(db, "controle_codigos", packageId));
          if (pacoteSnap.exists()) pacoteEtiqueta = { id: pacoteSnap.id, ...pacoteSnap.data() };
        }
        if (pacoteEtiqueta === p && p.codigo) {
          pacoteEtiqueta = await buscarPacote(String(p.codigo));
        }
        if (!pacoteEtiqueta || pacoteEtiqueta === p) {
          throw new Error("Não encontrei o pacote vinculado a esta devolução pendente.");
        }
      }
      if (!pacoteEtiqueta) throw new Error("O pacote não foi encontrado.");
      if (!cadastros.enderecoEmpresaDe(pacoteEtiqueta)) {
        throw new Error("A empresa deste pacote está sem endereço cadastrado. Confira o cadastro antes de imprimir.");
      }
      etiquetas([pacoteEtiqueta]);
    } catch (erro) {
      setAviso({ texto: (erro as Error).message, erro: true });
    } finally {
      setImprimindoId(null);
    }
  }

  return (
    <div className="ag devolucoes-estacao">
      <header className="devolucoes-cabecalho">
        <div>
          <span className="devolucoes-kicker">ÁGUIA EXPRESS · BASE</span>
          <h1>Estação de devoluções</h1>
          <p>Painel do setor. Os registros são atualizados automaticamente enquanto esta tela fica aberta.</p>
        </div>
        <span className="devolucoes-conexao"><i /> Sincronização automática</span>
      </header>

      <div className="ag-card devolucoes-receber">
        <div className="devolucoes-receber-titulo">
          <div><h3>Receber pacote devolvido</h3><p>Bipe o código para registrar a chegada e anexar a foto.</p></div>
          <span className="devolucoes-etapa">ETAPA 1 · RECEBIMENTO</span>
        </div>
        <form className="ag-linha devolucoes-leitor" onSubmit={localizar}>
          <select value={local} onChange={(e) => { setLocal(e.target.value as "BASE" | "CLIENTE"); setPacote(null); }}>
            <option value="BASE">Na base</option>
            {podeCliente && <option value="CLIENTE">No cliente</option>}
          </select>
          <input ref={codigoInput} autoFocus style={{ flex: 1, minWidth: 220 }} value={codigo} onChange={(e) => setCodigo(e.target.value)} placeholder="Bipe ou digite o código do pacote" aria-label="Código do pacote devolvido" />
          <button className="ag-btn primario" disabled={ocupado}>Localizar</button>
        </form>
        {aviso && <div className={`ag-aviso ${aviso.erro ? "erro" : ""}`} style={{ marginTop: 10 }}>{aviso.texto}</div>}
        {pacote && (
          <div className="ag-secao" style={{ marginTop: 12 }}>
            <div className="ag-linha">
              <strong>{String(pacote.codigo || pacote.id)}</strong>
              <span className="ag-selo empresa">{cadastros.empresaDe(pacote)}</span>
              <span className="ag-selo">{String(pacote.status || "SEM STATUS")}</span>
              <span className="ag-selo">{String(pacote.tipo || "—")}</span>
            </div>
            <p>Entregador: {cadastros.nomeDe(pacote.usuario)} · {enderecoDe(pacote) || "Endereço não informado"}</p>
            <div className="ag-grid" style={{ margin: "10px 0" }}>
              <label className="ag-campo">Nome<input value={nome} onChange={(e) => setNome(e.target.value)} /></label>
              <label className="ag-campo">Observação / motivo<input value={observacao} onChange={(e) => setObservacao(e.target.value)} /></label>
            </div>
            <Fotos fotos={fotos} onChange={setFotos} maximo={1} />
            <div className="ag-linha" style={{ marginTop: 10 }}>
              <button className="ag-btn primario" disabled={ocupado || !fotos.length} onClick={() => void confirmar()}>
                {ocupado ? "Salvando…" : "Confirmar devolução"}
              </button>
              <button className="ag-btn" onClick={() => setPacote(null)}>Cancelar</button>
            </div>
          </div>
        )}
      </div>

      <div className="ag-linha">
        {([["PENDENTE", "Pendentes"], ["BASE", "Na base"], ["CLIENTE", "No cliente"]] as const).map(([id, rotulo]) => (
          <button key={id} className={`ag-btn ${aba === id ? "ativo" : ""}`} onClick={() => trocarAba(id)}>
            {rotulo} ({porAba[id].length})
          </button>
        ))}
      </div>

      <div className="ag-card">
        {aba === "BASE" && (
          <div className="devolucoes-retorno">
            <div>
              <span className="devolucoes-etapa">ETAPA 2 · RETORNO AO CLIENTE</span>
              <h3>Preparar pacotes para voltar ao cliente</h3>
              <p>Marque somente os pacotes que o entregador levará da base ao setor de devolução da empresa.</p>
            </div>
            <button
              className="ag-btn primario"
              disabled={!selecionados.length || selecaoSemEndereco.length > 0}
              onClick={() => etiquetas(selecionados)}
              title={selecaoSemEndereco.length ? "Confira o endereço cadastrado da empresa antes de imprimir." : undefined}
            >
              <Printer size={16} /> Imprimir retorno ao cliente ({selecionados.length})
            </button>
          </div>
        )}
        {aba === "BASE" && selecaoSemEndereco.length > 0 && (
          <div className="ag-aviso erro devolucoes-alerta-endereco">
            {selecaoSemEndereco.length === 1
              ? `O pacote ${String(selecaoSemEndereco[0].codigo || selecaoSemEndereco[0].id)} está sem endereço cadastrado na empresa vinculada.`
              : `${selecaoSemEndereco.length} pacotes selecionados estão sem endereço cadastrado nas empresas vinculadas.`}
            {" "}A impressão fica bloqueada até o endereço da empresa estar disponível.
          </div>
        )}
        {aba === "BASE" && selecionados.length > 0 && selecaoSemEndereco.length === 0 && (
          <div className="devolucoes-confirmacao-endereco">
            As etiquetas usarão o endereço cadastrado e o nome da empresa como destinatário.
          </div>
        )}
        <div className="ag-linha devolucoes-filtros" style={{ marginBottom: 12 }}>
          <input style={{ flex: 1, minWidth: 200 }} value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar código, empresa, pessoa ou endereço" />
          <select value={empresa} onChange={(e) => setEmpresa(e.target.value)}>
            <option value="">Todas as empresas</option>
            {empresas.map((e) => <option key={e}>{e}</option>)}
          </select>
          <input type="date" value={de} onChange={(e) => setDe(e.target.value)} aria-label="Data inicial" />
          <input type="date" value={ate} onChange={(e) => setAte(e.target.value)} aria-label="Data final" />
          <button className="ag-btn" disabled={!lista.length} onClick={() => baixarCsv(`devolucoes_${aba.toLowerCase()}.csv`, [
            ["Código", "Empresa", "Tipo", "Data", aba === "PENDENTE" ? "Entregador" : "Registrado por", "Entregador anterior", "Endereço", "Observação"],
            ...lista.map((p) => [p.codigo || p.id, cadastros.empresaDe(p), p.tipo, dataHora(dataDe(p)), quem(p), p.usuarioAnterior ? cadastros.nomeDe(p.usuarioAnterior) : "", enderecoDe(p), p.observacao || p.motivo]),
          ])}>
            <Download size={15} /> Planilha
          </button>
        </div>
        {erroLista && <div className="ag-aviso erro">{erroLista}</div>}
        {!erroLista && (devolvidos === null || pendentes === null) ? <div className="ag-vazio">Carregando…</div>
          : !lista.length ? <div className="ag-vazio">Nenhuma devolução nesta lista.</div> : (
          <div className="ag-scroll">
            <table className="ag-tabela">
              <thead><tr>
                {aba === "BASE" && <th><input type="checkbox" checked={lista.length > 0 && selecionados.length === lista.length}
                  onChange={(e) => setMarcados(new Set(e.target.checked ? lista.map((p) => p.id) : []))} aria-label="Selecionar todos" /></th>}
                <th>Código</th><th>Empresa</th><th>Tipo</th><th>Data</th>
                <th>{aba === "PENDENTE" ? "Entregador" : "Registrado por"}</th><th>{aba === "PENDENTE" ? "Situação / prazo" : "Endereço"}</th><th></th>
              </tr></thead>
              <tbody>
                {lista.map((p) => (
                  <tr key={p.id}>
                    {aba === "BASE" && <td><input type="checkbox" checked={marcados.has(p.id)} onChange={() => setMarcados((s) => {
                      const n = new Set(s); n.has(p.id) ? n.delete(p.id) : n.add(p.id); return n;
                    })} aria-label={`Selecionar ${p.codigo || p.id}`} /></td>}
                    <td><strong>{String(p.codigo || p.id)}</strong></td>
                    <td><span className="ag-selo empresa">{cadastros.empresaDe(p)}</span></td>
                    <td>{String(p.tipo || "—")}</td>
                    <td>{dataHora(dataDe(p))}</td>
                    <td>{quem(p)}</td>
                    <td>{aba === "PENDENTE"
                      ? <>{p.status === "ANALISE" ? "Em análise" : (paraData(p.prazo)?.getTime() ?? Infinity) <= Date.now() ? "Prazo vencido" : "Aguardando devolução"}<br />{dataHora(p.prazo)}</>
                      : enderecoDe(p) || "—"}</td>
                    <td>
                      <div className="ag-linha">
                      <button className="ag-btn" onClick={() => setDetalhe(p)}>Ver</button>
                      <button
                        className="ag-btn"
                        disabled={imprimindoId === p.id || (aba !== "PENDENTE" && !cadastros.enderecoEmpresaDe(p))}
                        onClick={() => void imprimirLinha(p)}
                        title={!cadastros.enderecoEmpresaDe(p) && aba !== "PENDENTE" ? "Endereço da empresa não cadastrado" : "Imprimir etiqueta"}
                        aria-label={`Imprimir etiqueta de ${String(p.codigo || p.id)}`}
                      >
                        <Printer size={14} />
                      </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {detalhe && (
        <div className="ag-fundo" onClick={() => setDetalhe(null)}>
          <div className="ag-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ag-linha" style={{ justifyContent: "space-between" }}>
              <h2>{String(detalhe.codigo || detalhe.id)}</h2>
              <button className="ag-btn" onClick={() => setDetalhe(null)}>Fechar</button>
            </div>
            <dl className="ag-dl">
              <dt>Empresa</dt><dd>{cadastros.empresaDe(detalhe)}</dd>
              <dt>Tipo</dt><dd>{String(detalhe.tipo || "—")}</dd>
              <dt>Status</dt><dd>{String(detalhe.status || "—")}</dd>
              <dt>Local da devolução</dt><dd>{detalhe.modeloId ? "Pendente" : detalhe.localDevolucao === "CLIENTE" ? "No cliente" : "Na base"}</dd>
              <dt>Data</dt><dd>{dataHora(detalhe.dataDevolucao ?? detalhe.criadoEm ?? detalhe.data)}</dd>
              <dt>Registrado por</dt><dd>{cadastros.nomeDe(detalhe.usuarioAcao || detalhe.criadoPor)}</dd>
              <dt>Entregador</dt><dd>{cadastros.nomeDe(detalhe.usuarioAnterior || detalhe.usuario)}</dd>
              <dt>Nome informado</dt><dd>{String(detalhe.nome || detalhe.nomeRecebedor || "—")}</dd>
              <dt>Endereço</dt><dd>{enderecoDe(detalhe) || "—"}</dd>
              <dt>Observação / motivo</dt><dd>{String(detalhe.observacao || detalhe.motivo || "—")}</dd>
            </dl>
            {detalhe.fotoDevolucao && <div className="ag-miniaturas"><a href={detalhe.fotoDevolucao} target="_blank" rel="noreferrer"><img src={detalhe.fotoDevolucao} alt="Foto da devolução" /></a></div>}
            {Array.isArray(detalhe.historico) && (
              <div className="ag-secao"><h3>Histórico</h3><ul className="ag-linha-tempo">
                {detalhe.historico.map((h: any, i: number) => (
                  <li key={i}>{String(h.status || "").replace(/_/g, " ")}<small>{dataHora(h.dataHora)} {h.usuario ? `· ${cadastros.nomeDe(h.usuario)}` : ""}</small></li>
                ))}
              </ul></div>
            )}
          </div>
        </div>
      )}
      {areaImpressao}
    </div>
  );
}
