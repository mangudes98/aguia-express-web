// ARQUIVO: src/App.tsx
import { Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { AcessoProvider, PaginaId, PAGINAS, useAcesso } from "./lib/acesso";
import Devolucoes from "./pages/Devolucoes";
import Ocorrencias from "./pages/Ocorrencias";
import AppLayout from "./components/layout/AppLayout";
import Inicio from "./pages/Inicio";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import Empresas from "./pages/Empresas";
import Usuarios from "./pages/Usuarios";
import Operacao from "./pages/Operacao";
import Mapa from "./pages/Mapa";
import Financeiro from "./pages/Financeiro";
import Configuracoes from "./pages/Configuracoes";
import PacoteDetalhe from "./pages/PacoteDetalhe";
import Coleta from "./pages/Coleta";
import Rastreamento from "./pages/Rastreamento";
import WhatsApp from "./pages/whatsapp";
import FinanceiroGeral from "./pages/FinanceiroGeral";
import PoliticaPrivacidade from "./pages/PoliticaPrivacidade";

const CARREGANDO = <div className="screen-loader">Carregando Águia Express...</div>;

/** Primeira página liberada para quem entrou; null = sem acesso ao site. */
function useInicio() {
  const { paginas } = useAcesso();
  return PAGINAS.find((p) => paginas.includes(p.id))?.rota ?? null;
}

function SemAcesso() {
  const { logout } = useAuth();
  return (
    <div className="screen-loader" style={{ flexDirection: "column", gap: 12, textAlign: "center", padding: 24 }}>
      <strong>Seu usuário não tem acesso ao site.</strong>
      <span>Fale com o administrador.</span>
      <button className="primary" onClick={() => void logout()}>Sair</button>
    </div>
  );
}

function LoginRedirect() {
  const { user, loading } = useAuth();
  const { carregando } = useAcesso();
  const inicio = useInicio();
  if (loading || carregando) return CARREGANDO;
  if (user) return inicio ? <Navigate to={inicio} replace /> : <SemAcesso />;
  return <Login />;
}

function Protected() {
  const { user, loading } = useAuth();
  const { carregando, paginas } = useAcesso();
  if (loading || carregando) return CARREGANDO;
  if (!user) return <Navigate to="/login" replace />;
  if (!paginas.length) return <SemAcesso />;
  return <AppLayout />;
}

/** Bloqueia a página também para quem digita o endereço direto. */
function Pagina({ id, children }: { id: PaginaId | PaginaId[]; children: React.ReactElement }) {
  const { pode } = useAcesso();
  const inicio = useInicio();
  const liberada = ([] as PaginaId[]).concat(id).some(pode);
  return liberada ? children : <Navigate to={inicio ?? "/login"} replace />;
}

export default function App() {
  return (
    <AuthProvider>
      <AcessoProvider>
      <Routes>
        <Route
          path="/politica-de-privacidade"
          element={<PoliticaPrivacidade />}
        />
        <Route path="/" element={<Inicio />} />
        <Route path="/login" element={<LoginRedirect />} />
        <Route element={<Protected />}>
          <Route path="/dashboard" element={<Pagina id="dashboard"><Dashboard /></Pagina>} />
          <Route path="/pacotes/:id" element={<Pagina id={["operacao", "rastreamento", "dashboard"]}><PacoteDetalhe /></Pagina>} />
          <Route path="/empresas" element={<Pagina id="empresas"><Empresas /></Pagina>} />
          <Route path="/usuarios" element={<Pagina id="usuarios"><Usuarios /></Pagina>} />
          <Route path="/operacao" element={<Pagina id="operacao"><Operacao /></Pagina>} />
          <Route path="/devolucoes" element={<Pagina id="devolucoes"><Devolucoes /></Pagina>} />
          <Route path="/ocorrencias" element={<Pagina id="ocorrencias"><Ocorrencias /></Pagina>} />
          <Route path="/coletas/*" element={<Pagina id="coletas"><Coleta /></Pagina>} />
          <Route path="/mapa" element={<Pagina id="mapa"><Mapa /></Pagina>} />
          <Route path="/rastreamento" element={<Pagina id="rastreamento"><Rastreamento /></Pagina>} />
          <Route path="/financeiro" element={<Pagina id="financeiro"><Financeiro /></Pagina>} />
          <Route path="/financeiro-geral" element={<Pagina id="financeiro-geral"><FinanceiroGeral /></Pagina>} />
          <Route path="/whatsapp" element={<Pagina id="whatsapp"><WhatsApp /></Pagina>} />
          <Route path="/configuracoes" element={<Pagina id="configuracoes"><Configuracoes /></Pagina>} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </AcessoProvider>
    </AuthProvider>
  );
}
