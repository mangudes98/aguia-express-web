// Etiquetas Águia 100 x 150 mm: layout oficial (pacote) e de devolução.
import { useEffect, useRef, useState, ReactNode } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import modelo from "../../assets/package_label_template.png";

export type DadosEtiqueta = {
  codigo: string;
  /** Conteúdo do QR. Para ML/Shopee mantém o código original já existente. */
  qr: string;
  tipo: string;
  empresa: string;
  endereco: string;
  recebedor: string;
  observacao: string;
};

const fonte = (texto: string, base: number, cabem: number) =>
  `${Math.max(base * 0.45, Math.min(base, (base * cabem) / Math.max(1, texto.length)))}mm`;

export function EtiquetaAguia({ d }: { d: DadosEtiqueta }) {
  const campo = (texto: string, left: number, top: number, width: number, height: number, size: string, topo = false) => (
    <div className="v" style={{ left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%`, fontSize: size, alignItems: topo ? "flex-start" : "center" }}>
      {texto}
    </div>
  );
  return (
    <div className="ag-etiqueta">
      <img className="fundo" src={modelo} alt="" />
      {campo(d.tipo, 19.72, 16.08, 21.4, 3.2, fonte(d.tipo, 2.7, 13))}
      {campo(d.codigo, 70.9, 16.08, 23.8, 3.2, fonte(d.codigo, 2.7, 13))}
      <div className="qr">
        <QRCodeSVG value={d.qr} size={400} level={d.qr.length > 80 ? "M" : "H"} includeMargin />
      </div>
      {campo(d.empresa || "Não informada", 22.3, 53.25, 72.5, 4.4, fonte(d.empresa, 2.8, 40))}
      {campo(d.endereco || "Endereço não informado", 22.3, 62.9, 72.5, 9.5, fonte(d.endereco, 2.65, 130), true)}
      {campo(d.recebedor, 20.5, 78, 74, 3.5, fonte(d.recebedor, 2.75, 40))}
      {campo(d.observacao, 20.3, 84.4, 74, 7.2, fonte(d.observacao, 2.45, 140), true)}
    </div>
  );
}

export type DadosDevolucao = {
  codigo: string;
  empresa: string;
  tipo: string;
  local: string;
  data: string;
  recebidoPor: string;
  endereco: string;
  destinatario: string;
  observacao: string;
};

export function EtiquetaDevolucao({ d }: { d: DadosDevolucao }) {
  const campo = (rotulo: string, texto: ReactNode) => (
    <div className="campo"><b>{rotulo}</b>{texto || "—"}</div>
  );
  return (
    <div className="ag-etiqueta ag-devolucao">
      <div className="titulo">DEVOLUÇÃO</div>
      <div className="empresa">{d.empresa}</div>
      <div className="qr-dev">
        <QRCodeSVG value={d.codigo} size={170} level="M" style={{ width: "42mm", height: "42mm" }} />
        {d.codigo}
      </div>
      {campo("Tipo", d.tipo)}
      {campo("Devolvido", `${d.local} · ${d.data}`)}
      {campo("Registrado por", d.recebidoPor)}
      {campo("Destinatário", d.destinatario)}
      {campo("Endereço da empresa", d.endereco)}
      {campo("Observação", d.observacao)}
      <div style={{ marginTop: "auto", textAlign: "center", fontWeight: 900 }}>ÁGUIA EXPRESS</div>
    </div>
  );
}

/** Imprime somente as etiquetas informadas, uma por página. */
export function useImpressao() {
  const [conteudo, setConteudo] = useState<ReactNode>(null);
  const alvo = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!conteudo) return;
    let ativo = true;
    const fim = () => setConteudo(null);
    document.body.classList.add("ag-imprimindo");
    window.addEventListener("afterprint", fim);
    Promise.all(
      Array.from(alvo.current?.querySelectorAll("img") ?? []).map((i) => i.decode().catch(() => undefined)),
    ).then(() => { if (ativo) window.print(); });
    return () => {
      ativo = false;
      window.removeEventListener("afterprint", fim);
      document.body.classList.remove("ag-imprimindo");
    };
  }, [conteudo]);

  return {
    imprimir: (etiquetas: ReactNode) => setConteudo(etiquetas),
    areaImpressao: conteudo ? createPortal(<div className="ag-impressao" ref={alvo}><style>{"@page{size:100mm 150mm;margin:0}"}</style>{conteudo}</div>, document.body) : null,
  };
}
