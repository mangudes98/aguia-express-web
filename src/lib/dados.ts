// Funções compartilhadas por Devoluções, Ocorrências e Etiquetas.
import { useEffect, useState } from "react";
import { collection, doc, DocumentData, getDoc, getDocs, limit, query, where } from "firebase/firestore";
import { getDownloadURL, getStorage, ref, uploadBytes } from "firebase/storage";
import app, { db } from "../services/firebase/firebase";
import { extractScannedCode } from "../services/packageTransferHid";

export type Registro = Record<string, any> & { id: string };

export function paraData(v: any): Date | null {
  if (!v) return null;
  if (typeof v.toDate === "function") return v.toDate();
  return v instanceof Date ? v : null;
}

export function dataHora(v: any): string {
  const d = paraData(v);
  return d ? d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—";
}

export const moeda = (v: unknown) =>
  typeof v === "number" ? v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "Não informado";

export function lerValor(texto: string): number | null {
  const t = texto.trim();
  if (!t) return null;
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

export const semAcento = (v: unknown) =>
  String(v ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function enderecoDe(p: Record<string, any>): string {
  return [p.rua, p.numero, p.bairro, p.cidade, p.estado, p.cep]
    .map((x) => String(x ?? "").trim())
    .filter(Boolean)
    .join(", ") || String(p.endereco ?? "");
}

/** Aceita QR do Mercado Livre, Shopee, VAPT, sorter ou código digitado. */
export async function buscarPacote(entrada: string): Promise<Registro | null> {
  const lido = extractScannedCode(entrada);
  if (!lido) return null;
  const tentativas = [...new Set([lido.code, lido.code.toUpperCase(), entrada.trim()])].filter(Boolean);
  for (const codigo of tentativas) {
    if (!codigo.includes("/") && codigo.length < 300) {
      const direto = await getDoc(doc(db, "controle_codigos", codigo));
      if (direto.exists()) return { id: direto.id, ...direto.data() };
    }
    const achado = await getDocs(query(collection(db, "controle_codigos"), where("codigo", "==", codigo), limit(1)));
    if (!achado.empty) return { id: achado.docs[0].id, ...achado.docs[0].data() };
  }
  return null;
}

export type Cadastros = {
  /** Identifica a empresa/cliente dono do pacote. */
  empresaDe: (pacote: Record<string, any>) => string;
  nomeDe: (email: unknown) => string;
};

export function useCadastros(): Cadastros {
  const [dados, setDados] = useState<{
    empresas: Map<string, DocumentData>;
    pastas: Map<string, DocumentData>;
    usuarios: Map<string, string>;
  }>({ empresas: new Map(), pastas: new Map(), usuarios: new Map() });

  useEffect(() => {
    let ativo = true;
    const ler = async (nome: string) => {
      try {
        const s = await getDocs(collection(db, nome));
        return new Map(s.docs.map((d) => [d.id, d.data()]));
      } catch (e) {
        console.warn(`Sem acesso a ${nome}:`, e);
        return new Map<string, DocumentData>();
      }
    };
    Promise.all([ler("empresas"), ler("coletas"), ler("usuarios")]).then(([empresas, pastas, us]) => {
      if (ativo) {
        setDados({
          empresas,
          pastas,
          usuarios: new Map([...us].map(([id, d]) => [id.toLowerCase(), String(d.nome || id)])),
        });
      }
    });
    return () => { ativo = false; };
  }, []);

  return {
    empresaDe(p) {
      const chave = String(p.pastaColeta || p.empresa || "").trim();
      const pasta = dados.pastas.get(chave) ?? dados.pastas.get(String(p.empresa ?? ""));
      const empresa = dados.empresas.get(String(pasta?.empresaId ?? p.empresaId ?? p.empresa ?? ""));
      return String(
        empresa?.nome || pasta?.empresaNome || pasta?.nomeEmpresa || pasta?.nome || p.empresaNome || p.empresa || "Sem empresa",
      );
    },
    nomeDe(email) {
      const e = String(email ?? "").trim().toLowerCase();
      return e ? dados.usuarios.get(e) ?? e : "Não informado";
    },
  };
}

export async function enviarArquivo(caminho: string, arquivo: File): Promise<string> {
  const r = ref(getStorage(app), caminho);
  await uploadBytes(r, arquivo, { contentType: arquivo.type || "image/jpeg" });
  return getDownloadURL(r);
}

export async function enviarFotos(caminho: string, fotos: File[]): Promise<string[]> {
  const urls: string[] = [];
  for (let i = 0; i < fotos.length; i++) {
    urls.push(await enviarArquivo(`${caminho}/${Date.now()}_${i}.jpg`, fotos[i]));
  }
  return urls;
}

export function baixarCsv(nome: string, linhas: unknown[][]) {
  const texto = linhas
    .map((l) => l.map((v) => {
      let t = String(v ?? "");
      if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; // evita fórmula no Excel
      return `"${t.replace(/"/g, '""')}"`;
    }).join(";"))
    .join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff" + texto], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  URL.revokeObjectURL(url);
}
