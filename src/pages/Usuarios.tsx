import { useEffect, useMemo, useState } from "react";
import { collection, onSnapshot } from "firebase/firestore";
import {
  ChevronRight,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";

import PageHeader from "../components/ui/PageHeader";
import UsuarioForm from "../components/usuarios/UsuarioForm";
import { db } from "../services/firebase/firebase";

const GOLD = "#C9A227";

type TipoUsuario = "admin" | "operador" | "empresa" | "entregador";

type UsuarioData = {
  id: string;
  email?: string;
  nome?: string;
  cpf?: string;
  telefone?: string;
  rua?: string;
  bairro?: string;
  cep?: string;
  numero?: string;
  endereco?: string;
  lat?: number | null;
  lng?: number | null;
  pix?: string;
  banco?: string;
  favorecido?: string;
  regiao?: string;
  tipo?: TipoUsuario;
  permissoes?: Record<string, unknown>;
};

export default function Usuarios() {
  const [usuarios, setUsuarios] = useState<UsuarioData[]>([]);
  const [loading, setLoading] = useState(true);

  const [busca, setBusca] = useState("");

  const [modal, setModal] = useState<"novo" | "editar" | null>(null);
  const [usuarioSelecionado, setUsuarioSelecionado] =
    useState<UsuarioData | null>(null);

  // ============================================================
  // CARREGAR USUÁRIOS
  // SOMENTE DEPOIS DA PERMISSÃO
  // ============================================================

  useEffect(() => {
    const unsubscribe = onSnapshot(
      collection(db, "usuarios"),
      (snapshot) => {
        const lista = snapshot.docs
          .map(
            (item) =>
              ({
                id: item.id,
                ...item.data(),
              }) as UsuarioData
          )
          .sort((a, b) =>
            (a.nome || a.id).localeCompare(
              b.nome || b.id,
              "pt-BR"
            )
          );

        setUsuarios(lista);
        setLoading(false);
      },
      () => {
        setUsuarios([]);
        setLoading(false);
      }
    );

    return unsubscribe;
  }, []);

  const filtrados = useMemo(() => {
    const texto = busca.trim().toLowerCase();

    if (!texto) return usuarios;

    return usuarios.filter((usuario) => {
      return [
        usuario.id,
        usuario.email,
        usuario.nome,
        usuario.telefone,
        usuario.regiao,
        usuario.tipo,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(texto);
    });
  }, [usuarios, busca]);

  // ============================================================
  // PÁGINA NORMAL
  // ============================================================

  return (
    <div>
      <PageHeader
        title="Usuários"
        subtitle={`${filtrados.length} usuário(s) encontrado(s).`}
        action={
          <div className="header-actions">
            <button
              className="secondary"
              onClick={() => setLoading(true)}
              title="Atualizar"
            >
              <RefreshCw size={16} />
              Atualizar
            </button>

            <button
              className="primary"
              onClick={() => {
                setUsuarioSelecionado(null);
                setModal("novo");
              }}
            >
              <Plus size={17} />
              Novo usuário
            </button>
          </div>
        }
      />

      <section className="card">
        <div
          className="search"
          style={{ marginBottom: 18 }}
        >
          <Search size={17} />

          <input
            value={busca}
            onChange={(e) =>
              setBusca(e.target.value)
            }
            placeholder="Buscar por nome, usuário, telefone, região ou tipo..."
          />
        </div>

        {loading ? (
          <div className="empty">
            <Loader2 size={25} />
            Carregando usuários...
          </div>
        ) : filtrados.length === 0 ? (
          <div className="empty">
            <Users size={42} />

            <div>
              <strong>
                Nenhum usuário cadastrado
              </strong>

              <p>
                Crie um novo usuário para começar.
              </p>
            </div>
          </div>
        ) : (
          <div
            style={{
              display: "grid",
              gap: 10,
            }}
          >
            {filtrados.map((usuario) => {
              const nome =
                usuario.nome?.trim() ||
                usuario.id;

              const inicial =
                nome.charAt(0).toUpperCase() ||
                "?";

              return (
                <button
                  key={usuario.id}
                  type="button"
                  onClick={() => {
                    setUsuarioSelecionado(usuario);
                    setModal("editar");
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 14,
                    width: "100%",
                    padding: 14,
                    background: "#fff",
                    border:
                      "1px solid #e5e7eb",
                    borderRadius: 12,
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <div
                    style={{
                      width: 46,
                      height: 46,
                      minWidth: 46,
                      borderRadius: "50%",
                      display: "grid",
                      placeItems: "center",
                      background: "#fff8e1",
                      color: GOLD,
                      border:
                        "1px solid #ead38b",
                      fontWeight: 800,
                      fontSize: 17,
                    }}
                  >
                    {inicial}
                  </div>

                  <div
                    style={{
                      flex: 1,
                      minWidth: 0,
                    }}
                  >
                    <div
                      style={{
                        fontWeight: 700,
                        color: "#111827",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {nome}
                    </div>

                    <div
                      style={{
                        fontSize: 13,
                        color: "#6b7280",
                        marginTop: 3,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {usuario.id}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: 6,
                        marginTop: 7,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 11,
                          padding:
                            "3px 8px",
                          borderRadius: 999,
                          background:
                            "#f3f4f6",
                          color: "#374151",
                        }}
                      >
                        {usuario.tipo ||
                          "entregador"}
                      </span>

                      {usuario.regiao && (
                        <span
                          style={{
                            fontSize: 11,
                            padding:
                              "3px 8px",
                            borderRadius: 999,
                            background:
                              "#eff6ff",
                            color: "#2563eb",
                          }}
                        >
                          {usuario.regiao}
                        </span>
                      )}
                    </div>
                  </div>

                  <ChevronRight
                    size={20}
                    color="#9ca3af"
                  />
                </button>
              );
            })}
          </div>
        )}
      </section>

      {modal && (
        <UsuarioForm
          usuarioId={modal === "editar" ? usuarioSelecionado?.id ?? null : null}
          onClose={() => {
            setModal(null);
            setUsuarioSelecionado(null);
          }}
        />
      )}
    </div>
  );
}
