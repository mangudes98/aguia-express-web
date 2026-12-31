// Operação > Imprimir etiqueta: aplica o layout Águia a um código já existente
// (Mercado Livre, Shopee ou avulso). Não grava nem altera o pacote.
import { FormEvent, useState } from "react";
import { Printer, Trash2 } from "lucide-react";
import { buscarPacote, enderecoDe, useCadastros } from "../../lib/dados";
import { extractScannedCode } from "../../services/packageTransferHid";
import { DadosEtiqueta, EtiquetaAguia, useImpressao } from "./Etiquetas";

type Item = DadosEtiqueta & { chave: number; original: string; cadastrado: boolean };

function tipoDe(entrada: string, tipoSalvo: unknown): string {
  if (tipoSalvo) return String(tipoSalvo).replace(/_/g, " ").toUpperCase();
  const lido = extractScannedCode(entrada);
  if (lido?.fields.sender_id) return "MERCADO LIVRE";
  if (/^BR[A-Z0-9]+$/i.test(lido?.code ?? "")) return "SHOPEE";
  return "AVULSO";
}

/** Usa o QR original quando ele pertence mesmo a este código e está íntegro. */
function conteudoQr(raw: unknown, codigo: string): string {
  const texto = String(raw ?? "").trim();
  if (!texto || texto.length > 1000) return codigo;
  if (texto.startsWith("{")) {
    try { JSON.parse(texto); } catch { return codigo; }
  }
  return extractScannedCode(texto)?.code.toUpperCase() === codigo.toUpperCase() ? texto : codigo;
}

export default function ImprimirEtiquetas() {
  const { empresaDe } = useCadastros();
  const { imprimir, areaImpressao } = useImpressao();
  const [entrada, setEntrada] = useState("");
  const [itens, setItens] = useState<Item[]>([]);
  const [buscando, setBuscando] = useState(0);
  const [aviso, setAviso] = useState("");

  async function adicionar(e: FormEvent) {
    e.preventDefault();
    const texto = entrada.trim();
    if (!texto) return;
    setEntrada("");
    setAviso("");
    setBuscando((n) => n + 1);
    try {
      const p = await buscarPacote(texto);
      const codigo = String(p?.codigo || p?.id || extractScannedCode(texto)?.code || texto);
      const item: Item = {
        chave: Date.now() + Math.random(),
        original: texto,
        cadastrado: !!p,
        codigo,
        qr: conteudoQr(p?.raw || texto, codigo),
        tipo: tipoDe(texto, p?.tipo),
        empresa: p ? empresaDe(p) : "",
        endereco: p ? enderecoDe(p) : "",
        recebedor: String(p?.nomeRecebedor || p?.destinatario || ""),
        observacao: String(p?.observacao || ""),
      };
      setItens((atual) => atual.some((i) => i.codigo === codigo) ? atual : [...atual, item]);
      if (!p) setAviso(`${codigo} não está cadastrado. Preencha os dados antes de imprimir.`);
    } catch (erro) {
      console.error(erro);
      setAviso("Não foi possível consultar o código. Tente novamente.");
    } finally {
      setBuscando((n) => n - 1);
    }
  }

  const editar = (chave: number, campo: keyof DadosEtiqueta, valor: string) =>
    setItens((l) => l.map((i) => (i.chave === chave ? { ...i, [campo]: valor } : i)));

  return (
    <div className="ag">
      <div className="ag-card">
        <h3>Imprimir etiqueta Águia em código existente</h3>
        <p>Bipe ou digite o código (Mercado Livre, Shopee ou avulso) e tecle Enter. Pode bipar vários.</p>
        <form className="ag-linha" onSubmit={adicionar}>
          <input autoFocus style={{ flex: 1, minWidth: 220 }} value={entrada} onChange={(e) => setEntrada(e.target.value)} placeholder="Bipe o código aqui" />
          <button className="ag-btn">Adicionar</button>
          <button type="button" className="ag-btn primario" disabled={!itens.length || buscando > 0}
            onClick={() => imprimir(itens.map((i) => <EtiquetaAguia key={i.chave} d={i} />))}>
            <Printer size={15} /> Imprimir {itens.length || ""}
          </button>
          {itens.length > 0 && <button type="button" className="ag-btn perigo" onClick={() => setItens([])}>Limpar lista</button>}
        </form>
        {buscando > 0 && <p>Consultando…</p>}
        {aviso && <div className="ag-aviso erro">{aviso}</div>}
      </div>

      {itens.map((i) => (
        <div className="ag-card ag-linha" style={{ alignItems: "flex-start" }} key={i.chave}>
          <div className="ag-previa"><EtiquetaAguia d={i} /></div>
          <div style={{ flex: 1, minWidth: 240, display: "flex", flexDirection: "column", gap: 8 }}>
            <div className="ag-linha">
              <span className={`ag-selo ${i.cadastrado ? "verde" : "amarelo"}`}>{i.cadastrado ? "Cadastrado" : "Não cadastrado"}</span>
              <button className="ag-btn perigo" onClick={() => setItens((l) => l.filter((x) => x.chave !== i.chave))}><Trash2 size={14} /> Remover</button>
            </div>
            {(["tipo", "empresa", "endereco", "recebedor", "observacao"] as const).map((c) => (
              <label className="ag-campo" key={c}>
                {{ tipo: "Tipo", empresa: "Empresa", endereco: "Endereço", recebedor: "Recebedor", observacao: "Observação" }[c]}
                <input value={i[c]} onChange={(e) => editar(i.chave, c, e.target.value)} />
              </label>
            ))}
          </div>
        </div>
      ))}
      {areaImpressao}
    </div>
  );
}
