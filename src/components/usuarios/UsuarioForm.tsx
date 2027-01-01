// Cadastro de usuário igual ao app Operacional + páginas liberadas no site.
import { FormEvent, useEffect, useState } from "react";
import { collection, deleteField, doc, getDoc, getDocs, serverTimestamp, writeBatch } from "firebase/firestore";
import { deleteApp, initializeApp } from "firebase/app";
import { createUserWithEmailAndPassword, deleteUser, inMemoryPersistence, initializeAuth, signOut } from "firebase/auth";
import { getFunctions, httpsCallable } from "firebase/functions";
import app, { db } from "../../services/firebase/firebase";
import { acessosPadrao, PaginaId, PAGINAS, Papel, papelDe, useAcesso } from "../../lib/acesso";
import { GRUPOS_PERMISSAO, Permissoes, permissoesParaEdicao, permissoesParaSalvar } from "../../lib/permissoes";

const CAMPOS = ["nome", "cpf", "telefone", "rua", "numero", "bairro", "cep", "regiao", "pix", "banco", "favorecido"] as const;
const VALORES = ["ml", "shopee", "avulso"] as const;
type Campo = (typeof CAMPOS)[number] | (typeof VALORES)[number] | "email";
const vazio = () => Object.fromEntries([...CAMPOS, ...VALORES, "email"].map((k) => [k, ""])) as Record<Campo, string>;

const PAPEIS: Record<string, string> = { admin: "Administrador", operador: "Operador", empresa: "Empresa", entregador: "Entregador" };

function emailDeLogin(valor: string) {
  const login = valor.trim().toLowerCase();
  const email = login.includes("@") ? login : `${login}@gavioes.com`;
  if (!/^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/.test(email)) throw new Error("Informe um usuário ou e-mail válido.");
  return email;
}

function taxa(valor: string) {
  const t = valor.trim().replace(",", ".");
  if (!t) return 0;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) throw new Error("Informe um valor não negativo, como 2,50.");
  return n;
}

async function localizar(endereco: string): Promise<{ lat: number; lng: number } | null> {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=br&q=${encodeURIComponent(endereco)}`);
    const [p] = await r.json();
    return p ? { lat: Number(p.lat), lng: Number(p.lon) } : null;
  } catch {
    return null;
  }
}

/** Cria a conta em uma sessão separada para não derrubar o login de quem cadastra. */
async function criarConta(email: string, senha: string, salvarPerfil: () => Promise<void>) {
  const secundario = initializeApp(app.options, `criar-usuario-${Date.now()}`);
  const auth = initializeAuth(secundario, { persistence: inMemoryPersistence });
  try {
    const credencial = await createUserWithEmailAndPassword(auth, email, senha);
    try {
      await salvarPerfil();
    } catch (erro) {
      await deleteUser(credencial.user).catch(() => undefined);
      throw erro;
    }
  } finally {
    await signOut(auth).catch(() => undefined);
    await deleteApp(secundario);
  }
}

export default function UsuarioForm({ usuarioId, onClose }: { usuarioId: string | null; onClose: () => void }) {
  const { perfil, admin } = useAcesso();
  const editando = usuarioId !== null;
  const [form, setForm] = useState(vazio);
  const [senha, setSenha] = useState("");
  const [papel, setPapel] = useState<Papel>("operador");
  const [empresaId, setEmpresaId] = useState("");
  const [empresas, setEmpresas] = useState<{ id: string; nome: string }[]>([]);
  const [permissoes, setPermissoes] = useState<Permissoes>(() =>
    Object.fromEntries(Object.values(GRUPOS_PERMISSAO).flatMap((g) => Object.keys(g)).map((k) => [k, false])));
  const [acessos, setAcessos] = useState<PaginaId[]>([]);
  const [original, setOriginal] = useState<Record<string, any>>({});
  const [carregando, setCarregando] = useState(true);
  const [bloqueio, setBloqueio] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState<{ texto: string; erro?: boolean } | null>(null);
  const [novaSenha, setNovaSenha] = useState("");
  const [confirmaSenha, setConfirmaSenha] = useState("");

  useEffect(() => {
    let ativo = true;
    (async () => {
      try {
        const lista = await getDocs(collection(db, "empresas")).catch(() => null);
        if (ativo && lista) {
          setEmpresas(lista.docs.map((d) => ({ id: d.id, nome: String(d.data().nome || d.id) }))
            .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")));
        }
        if (usuarioId === null) return;
        const snap = await getDoc(doc(db, "usuarios", usuarioId));
        if (!snap.exists()) throw new Error("O usuário não foi encontrado.");
        const d = snap.data();
        const p = papelDe(d.tipo || "entregador");
        if (p === "desconhecido") throw new Error("O tipo deste cadastro não é suportado.");
        if (p === "admin" && !admin) throw new Error("Somente um administrador pode abrir este cadastro.");
        const ganhos = p === "empresa" ? {} : (await getDoc(doc(db, "config_ganhos", usuarioId))).data() ?? {};
        if (!ativo) return;
        const f = vazio();
        CAMPOS.forEach((k) => { f[k] = String(d[k] ?? ""); });
        VALORES.forEach((k) => { f[k] = String((ganhos as Record<string, unknown>)[k] ?? ""); });
        f.email = usuarioId;
        setForm(f);
        setOriginal(d);
        setPapel(p);
        setEmpresaId(String(d.empresaId ?? ""));
        const existentes = (d.permissoes ?? {}) as Permissoes;
        setPermissoes((atual) => ({ ...atual, ...permissoesParaEdicao(existentes) }));
        setAcessos(Array.isArray(d.acessosWeb) ? d.acessosWeb : p === "operador" ? acessosPadrao(existentes) : []);
      } catch (e) {
        if (ativo) setBloqueio((e as Error).message);
      } finally {
        if (ativo) setCarregando(false);
      }
    })();
    return () => { ativo = false; };
  }, [usuarioId, admin]);

  const mudar = (campo: Campo, valor: string) => setForm((f) => ({ ...f, [campo]: valor }));

  async function buscarCep() {
    const cep = form.cep.replace(/\D/g, "");
    if (cep.length !== 8) return setAviso({ texto: "Informe um CEP com 8 dígitos.", erro: true });
    try {
      const d = await (await fetch(`https://viacep.com.br/ws/${cep}/json/`)).json();
      if (d.erro) return setAviso({ texto: "CEP não encontrado.", erro: true });
      setForm((f) => ({ ...f, rua: d.logradouro || f.rua, bairro: d.bairro || f.bairro }));
    } catch {
      setAviso({ texto: "Consulta de CEP indisponível.", erro: true });
    }
  }

  async function salvar(e: FormEvent) {
    e.preventDefault();
    if (salvando || !perfil) return;
    setAviso(null);
    setSalvando(true);
    try {
      const email = editando ? usuarioId! : emailDeLogin(form.email);
      if (!editando && senha.length < 6) throw new Error("A senha deve ter pelo menos 6 caracteres.");
      if (!form.nome.trim()) throw new Error("Preencha o nome.");
      if (papel === "admin" && !admin) throw new Error("Selecione um tipo de usuário válido.");
      if (papel === "empresa" && !empresaId) throw new Error("Selecione a empresa vinculada.");
      const ganhos = papel === "empresa" ? null
        : { ml: taxa(form.ml), shopee: taxa(form.shopee), avulso: taxa(form.avulso) };

      const textos = Object.fromEntries(CAMPOS.map((k) => [k, form[k].trim()]));
      const endereco = [textos.rua, textos.numero, textos.bairro].filter(Boolean).join(", ");
      const anterior = [original.rua, original.numero, original.bairro].map((x) => String(x ?? "").trim()).filter(Boolean).join(", ");
      let coordenadas: { lat: number | null; lng: number | null } = { lat: null, lng: null };
      let semMapa = false;
      if (endereco) {
        if (endereco === anterior && textos.cep === String(original.cep ?? "").trim() && typeof original.lat === "number") {
          coordenadas = { lat: original.lat, lng: original.lng };
        } else {
          const achado = await localizar(`${endereco}, ${textos.cep}, Brasil`);
          if (achado) coordenadas = achado; else semMapa = true;
        }
      }

      let mapa: Permissoes;
      if (!admin) {
        // Como no app: só o ADM altera permissões.
        mapa = editando ? (original.permissoes ?? {}) : papel === "empresa" ? { pacotes: true, dashboard: true } : {};
      } else if (papel === "admin") mapa = {};
      else if (papel === "entregador") mapa = {
        coleta: permissoes.coleta === true,
        devolucao: permissoes.devolucao === true,
        recebimento: permissoes.recebimento === true,
      };
      else if (papel === "operador") mapa = permissoesParaSalvar(permissoes);
      else {
        const base = (original.permissoes ?? {}) as Permissoes;
        mapa = { ...base, pacotes: base.pacotes ?? true, dashboard: base.dashboard ?? true };
      }

      const dados: Record<string, any> = {
        email, ...textos, endereco, ...coordenadas, tipo: papel, permissoes: mapa,
        ...(papel === "empresa" ? { empresaId } : {}),
        ...(admin && papel === "operador" ? { acessosWeb: acessos } : {}),
      };

      const referencia = doc(db, "usuarios", email);
      const gravar = async () => {
        const lote = writeBatch(db);
        if (editando) {
          const tipoAtual = papelDe(original.tipo || "entregador");
          if (!admin && papel !== tipoAtual) throw new Error("Seu perfil não pode alterar o tipo do usuário.");
          if (tipoAtual === "empresa" && papel !== "empresa") Object.assign(dados, { empresaId: deleteField(), empresaNome: deleteField() });
          lote.update(referencia, dados);
        } else {
          // Operador criado por quem não é ADM começa sem páginas liberadas.
          if (!admin && papel === "operador") dados.acessosWeb = [];
          lote.set(referencia, { ...dados, dataCriacao: serverTimestamp() });
        }
        if (ganhos) lote.set(doc(db, "config_ganhos", email), ganhos, { merge: true });
        await lote.commit();
      };

      if (editando) await gravar();
      else {
        if ((await getDoc(referencia)).exists()) throw new Error("Já existe um cadastro para esse usuário.");
        await criarConta(email, senha, gravar);
      }
      setAviso({ texto: `${editando ? "Cadastro atualizado." : "Usuário criado."}${semMapa ? " Atenção: o endereço não foi localizado no mapa." : ""}` });
      setTimeout(onClose, semMapa ? 2500 : 800);
    } catch (erro) {
      setAviso({ texto: (erro as Error).message, erro: true });
      setSalvando(false);
    }
  }

  async function conta(acao: "senha" | "excluir") {
    if (!usuarioId || salvando) return;
    if (acao === "senha") {
      if (novaSenha.length < 6 || novaSenha.length > 128) return setAviso({ texto: "A senha precisa ter de 6 a 128 caracteres.", erro: true });
      if (novaSenha !== confirmaSenha) return setAviso({ texto: "As senhas não coincidem.", erro: true });
    } else if (window.prompt(`Para apagar a conta, digite: ${usuarioId}`)?.trim().toLowerCase() !== usuarioId.toLowerCase()) {
      return;
    }
    setSalvando(true);
    setAviso(null);
    try {
      const nome = acao === "senha" ? "adminChangeUserPassword" : "adminDeleteUserAccount";
      await httpsCallable(getFunctions(app, "us-central1"), nome)({
        email: usuarioId.toLowerCase(), documentId: usuarioId, ...(acao === "senha" ? { password: novaSenha } : {}),
      });
      setNovaSenha("");
      setConfirmaSenha("");
      setAviso({ texto: acao === "senha" ? "Senha alterada. O usuário precisará entrar novamente." : "Conta removida. O histórico foi preservado." });
      if (acao === "excluir") setTimeout(onClose, 700);
    } catch (erro) {
      setAviso({ texto: (erro as Error).message, erro: true });
    }
    setSalvando(false);
  }

  const campo = (k: Campo, rotulo: string, extra?: Record<string, unknown>) => (
    <label className="ag-campo">{rotulo}
      <input value={form[k]} onChange={(e) => mudar(k, e.target.value)} {...extra} />
    </label>
  );
  const marcar = (chave: string, rotulo: string) => (
    <label className="ag-check" key={chave}>
      <input type="checkbox" disabled={!admin} checked={permissoes[chave] === true}
        onChange={(e) => setPermissoes((p) => ({ ...p, [chave]: e.target.checked }))} />
      {rotulo}
    </label>
  );

  return (
    <div className="ag-fundo">
      <form className="ag-modal" onSubmit={salvar} autoComplete="off">
        <div className="ag-linha" style={{ justifyContent: "space-between" }}>
          <h2>{editando ? "Editar usuário" : "Novo usuário"}</h2>
          <button type="button" className="ag-btn" onClick={onClose}>Fechar</button>
        </div>
        {bloqueio ? <div className="ag-aviso erro">{bloqueio}</div> : carregando ? <div className="ag-vazio">Carregando…</div> : <>
          <div className="ag-secao">
            <h3>Acesso</h3>
            <div className="ag-grid">
              {campo("email", "Usuário ou e-mail", { disabled: editando, required: true, placeholder: "Sem @, vira usuario@gavioes.com" })}
              {!editando && <label className="ag-campo">Senha<input type="password" autoComplete="new-password" value={senha} onChange={(e) => setSenha(e.target.value)} required minLength={6} /></label>}
              <label className="ag-campo">Tipo
                <select value={papel} disabled={editando && !admin} onChange={(e) => setPapel(e.target.value as Papel)}>
                  {Object.entries(PAPEIS).filter(([id]) => id !== "admin" || admin).map(([id, r]) => <option key={id} value={id}>{r}</option>)}
                </select>
              </label>
              {papel === "empresa" && (
                <label className="ag-campo">Empresa vinculada
                  <select value={empresaId} onChange={(e) => setEmpresaId(e.target.value)}>
                    <option value="">Selecione</option>
                    {empresas.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
                  </select>
                </label>
              )}
            </div>
            {papel === "admin" && <p>Administrador tem acesso total.</p>}
          </div>

          <div className="ag-secao">
            <h3>Dados pessoais</h3>
            <div className="ag-grid">
              {campo("nome", "Nome", { required: true })}
              {campo("cpf", "CPF", { inputMode: "numeric" })}
              {campo("telefone", "Telefone", { inputMode: "tel" })}
            </div>
            <button type="button" className="ag-btn" style={{ marginTop: 10 }} onClick={() => {
              const t = form.telefone.replace(/\D/g, "");
              if (t) window.open(`https://wa.me/55${t}`, "_blank", "noopener");
              else setAviso({ texto: "Informe um telefone primeiro.", erro: true });
            }}>Abrir WhatsApp</button>
          </div>

          {admin && papel === "operador" && (
            <div className="ag-secao">
              <h3>Páginas liberadas no site</h3>
              <p>O operador só vê e abre o que estiver marcado.</p>
              <div className="ag-grid">
                {PAGINAS.map((p) => (
                  <label className="ag-check" key={p.id}>
                    <input type="checkbox" checked={acessos.includes(p.id)}
                      onChange={(e) => setAcessos((a) => e.target.checked ? [...a, p.id] : a.filter((x) => x !== p.id))} />
                    {p.nome}
                  </label>
                ))}
              </div>
            </div>
          )}

          {(papel === "operador" || papel === "entregador") && (
            <div className="ag-secao">
              <h3>Permissões no aplicativo</h3>
              {!admin && <p>Somente um administrador altera permissões.</p>}
              {papel === "entregador" ? (
                <div className="ag-linha">
                  {marcar("coleta", "Coleta")}
                  {marcar("devolucao", "Devolução")}
                  {marcar("recebimento", "Recebimento")}
                </div>
              ) : (
                <div className="ag-grid">
                  {Object.entries(GRUPOS_PERMISSAO).map(([grupo, itens]) => (
                    <div key={grupo}>
                      <strong style={{ fontSize: 12 }}>{grupo}</strong>
                      {Object.entries(itens).map(([k, r]) => marcar(k, r))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="ag-secao">
            <h3>Endereço e pagamento</h3>
            <div className="ag-grid">
              {campo("cep", "CEP", { inputMode: "numeric" })}
              {campo("rua", "Rua")}
              {campo("numero", "Número")}
              {campo("bairro", "Bairro")}
              {campo("regiao", "Região")}
              {campo("pix", "Chave Pix")}
              {campo("banco", "Banco")}
              {campo("favorecido", "Favorecido")}
            </div>
            <button type="button" className="ag-btn" style={{ marginTop: 10 }} onClick={() => void buscarCep()}>Consultar CEP</button>
          </div>

          {papel !== "empresa" && (
            <div className="ag-secao">
              <h3>Valores por entrega</h3>
              <div className="ag-grid">
                {campo("ml", "Mercado Livre", { inputMode: "decimal" })}
                {campo("shopee", "Shopee", { inputMode: "decimal" })}
                {campo("avulso", "Avulso", { inputMode: "decimal" })}
              </div>
            </div>
          )}

          {aviso && <div className={`ag-aviso ${aviso.erro ? "erro" : ""}`}>{aviso.texto}</div>}
          <button className="ag-btn primario" disabled={salvando} style={{ justifyContent: "center" }}>{salvando ? "Salvando…" : "Salvar usuário"}</button>

          {editando && admin && (
            <div className="ag-secao">
              <h3>Conta de acesso</h3>
              <div className="ag-grid">
                <label className="ag-campo">Nova senha<input type="password" autoComplete="new-password" value={novaSenha} onChange={(e) => setNovaSenha(e.target.value)} /></label>
                <label className="ag-campo">Repita a senha<input type="password" autoComplete="new-password" value={confirmaSenha} onChange={(e) => setConfirmaSenha(e.target.value)} /></label>
              </div>
              <div className="ag-linha" style={{ marginTop: 10 }}>
                <button type="button" className="ag-btn" disabled={salvando} onClick={() => void conta("senha")}>Alterar senha</button>
                <button type="button" className="ag-btn perigo" disabled={salvando} onClick={() => void conta("excluir")}>Apagar conta</button>
              </div>
            </div>
          )}
        </>}
      </form>
    </div>
  );
}
