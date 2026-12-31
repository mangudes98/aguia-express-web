// Controle de acesso do SITE. O ADM escolhe as páginas de cada operador em
// usuarios/{email}.acessosWeb. As permissões do app continuam em "permissoes".
import { createContext, ReactNode, useContext, useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { useAuth } from "../context/AuthContext";
import { db } from "../services/firebase/firebase";
import { permite, Permissoes } from "./permissoes";

export const PAGINAS = [
  { id: "dashboard", nome: "Dashboard", rota: "/dashboard" },
  { id: "empresas", nome: "Empresas", rota: "/empresas" },
  { id: "usuarios", nome: "Usuários", rota: "/usuarios" },
  { id: "operacao", nome: "Operação", rota: "/operacao" },
  { id: "devolucoes", nome: "Devoluções", rota: "/devolucoes" },
  { id: "ocorrencias", nome: "Ocorrências", rota: "/ocorrencias" },
  { id: "coletas", nome: "Coletas", rota: "/coletas" },
  { id: "rastreamento", nome: "Rastreamento", rota: "/rastreamento" },
  { id: "mapa", nome: "Mapa", rota: "/mapa" },
  { id: "financeiro", nome: "Financeiro", rota: "/financeiro" },
  { id: "financeiro-geral", nome: "Financeiro Geral", rota: "/financeiro-geral" },
  { id: "whatsapp", nome: "WhatsApp", rota: "/whatsapp" },
  { id: "configuracoes", nome: "Configurações", rota: "/configuracoes" },
] as const;

export type PaginaId = (typeof PAGINAS)[number]["id"];
export type Papel = "admin" | "operador" | "empresa" | "entregador" | "desconhecido";

export type Perfil = {
  email: string;
  nome: string;
  papel: Papel;
  permissoes: Permissoes;
  acessosWeb: string[] | null;
  empresaId: string;
};

export function papelDe(tipo: unknown): Papel {
  const t = String(tipo ?? "").trim().toLowerCase();
  if (t === "admin") return "admin";
  if (t === "operador" || t === "operator") return "operador";
  if (t === "empresa" || t === "company") return "empresa";
  if (t === "entregador" || t === "courier") return "entregador";
  return "desconhecido";
}

/** Operador ainda não configurado: mantém o que o site já mostrava a ele. */
export function acessosPadrao(p: Permissoes): PaginaId[] {
  const r: PaginaId[] = [];
  const operacao = permite(p, "operacao", "visualizar");
  if (permite(p, "usuarios", "visualizar")) r.push("usuarios");
  if (permite(p, "empresas", "visualizar")) r.push("empresas");
  if (operacao) r.push("dashboard", "operacao", "ocorrencias", "mapa", "whatsapp");
  if (permite(p, "devolucao", "visualizar")) r.push("devolucoes");
  if (permite(p, "coleta", "visualizar")) r.push("coletas");
  if (permite(p, "operacao", "pesquisar")) r.push("rastreamento");
  if (permite(p, "financeiro", "visualizar")) r.push("financeiro");
  return r;
}

export function paginasDe(perfil: Perfil | null): PaginaId[] {
  if (!perfil) return [];
  switch (perfil.papel) {
    case "admin":
      return PAGINAS.map((p) => p.id);
    case "operador":
      return perfil.acessosWeb
        ? PAGINAS.map((p) => p.id).filter((id) => perfil.acessosWeb!.includes(id))
        : acessosPadrao(perfil.permissoes);
    case "empresa":
      // Portal da empresa: somente a própria área.
      return ["empresas"];
    default:
      return []; // entregador não entra no site
  }
}

type Acesso = {
  perfil: Perfil | null;
  carregando: boolean;
  paginas: PaginaId[];
  pode: (pagina: PaginaId) => boolean;
  admin: boolean;
};

const Contexto = createContext<Acesso | null>(null);

export function AcessoProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [estado, setEstado] = useState<{ uid: string; perfil: Perfil | null }>({ uid: "", perfil: null });

  useEffect(() => {
    if (!user) return;
    const email = (user.email ?? "").toLowerCase();
    let parar: (() => void) | undefined;
    const ler = (id: string, alternativa?: string) => {
      parar = onSnapshot(
        doc(db, "usuarios", id),
        (snap) => {
          if (!snap.exists() && alternativa) {
            parar?.();
            ler(alternativa);
            return;
          }
          const d = snap.data();
          setEstado({
            uid: user.uid,
            perfil: d && d.ativo !== false
              ? {
                  email: email || snap.id,
                  nome: String(d.nome || email.split("@")[0]),
                  papel: papelDe(d.tipo),
                  permissoes: (d.permissoes ?? {}) as Permissoes,
                  acessosWeb: Array.isArray(d.acessosWeb) ? d.acessosWeb.map(String) : null,
                  empresaId: String(d.empresaId ?? ""),
                }
              : null,
          });
        },
        (erro) => {
          console.error("Erro ao carregar permissões:", erro);
          setEstado({ uid: user.uid, perfil: null });
        },
      );
    };
    // Cadastros usam o e-mail como ID; o UID fica como alternativa antiga.
    if (email) ler(email, user.uid);
    else ler(user.uid);
    return () => parar?.();
  }, [user]);

  const carregando = !!user && estado.uid !== user.uid;
  const perfil = user && !carregando ? estado.perfil : null;
  const paginas = paginasDe(perfil);
  return (
    <Contexto.Provider
      value={{ perfil, carregando, paginas, pode: (p) => paginas.includes(p), admin: perfil?.papel === "admin" }}
    >
      {children}
    </Contexto.Provider>
  );
}

export function useAcesso() {
  const c = useContext(Contexto);
  if (!c) throw new Error("useAcesso deve ser usado dentro de AcessoProvider");
  return c;
}
