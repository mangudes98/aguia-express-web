// ARQUIVO: src/pages/Login.tsx
import { FormEvent, useState } from "react";
import { useAuth } from "../context/AuthContext";
import logo from "../assets/logo.png";

const DOMINIO_LOGIN = "@gavioes.com";

export default function Login() {
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault(); setErro(""); setBusy(true);
    try {
  const identificador = email.trim().toLowerCase();
  const emailLogin = identificador.includes("@")
    ? identificador
    : `${identificador}${DOMINIO_LOGIN}`;

  // O redirecionamento segue as páginas liberadas (ver App.tsx).
  await login(emailLogin, senha);
}
    catch { setErro("E-mail ou senha inválidos."); }
    finally { setBusy(false); }
  }

  return <div className="login-screen">
     <div
       className="login-brand"
       style={{
         display: "flex",
         flexDirection: "column",
         alignItems: "center",
         textAlign: "center",
       }}
     >
       <div
         className="login-logo"
         style={{
           display: "flex",
           justifyContent: "center",
           width: "100%",
           height: "auto",
           position: "relative",
         }}
       >
         <img
           src={logo}
           alt="Águia Express"
           style={{
             display: "block",
             width: "280px",
             height: "280px",
             maxWidth: "90vw",
             flexShrink: 0,
             objectFit: "contain",
           }}
         />
       </div>
       <p
         style={{
           margin: "12px 0 0",
           position: "relative",
           zIndex: 1,
         }}
       >
         Gestão inteligente de entregas.
       </p>
     </div>
    <form className="login-card" onSubmit={submit}>
      <h2>Bem-vindo</h2><p>Acesse o painel da Águia Express.</p>
       <label>
         Usuário ou e-mail
         <input
           value={email}
           onChange={e => setEmail(e.target.value)}
           type="text"
           required
           autoComplete="username"
           placeholder="seu usuario aqui"
         />
       </label>
      <label>Senha<input value={senha} onChange={e => setSenha(e.target.value)} type="password" required placeholder="••••••••"/></label>
      {erro && <div className="error-box">{erro}</div>}
      <button className="primary full" disabled={busy}>{busy ? "Entrando..." : "Entrar"}</button>
    </form>
  </div>;
}
