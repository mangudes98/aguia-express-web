// Mesmas permissões do app Operacional (PermissionCatalog). Não mudar as chaves:
// o app lê estes mesmos campos em usuarios/{email}.permissoes.
export const GRUPOS_PERMISSAO: Record<string, Record<string, string>> = {
  "Usuários": { usuarios_visualizar: "Visualizar", usuarios_criar: "Criar", usuarios_editar: "Editar" },
  "Empresas": { empresas_visualizar: "Visualizar", empresas_criar: "Criar", empresas_editar: "Editar" },
  "Financeiro": { financeiro_visualizar: "Visualizar", financeiro_administrar: "Administrar" },
  "Operação": { operacao_visualizar: "Visualizar", operacao_pesquisar: "Pesquisar", operacao_editar_pacote: "Editar pacote" },
  "Devoluções": { devolucao_visualizar: "Visualizar", devolucao_administrar: "Administrar" },
  "Comunicados": { comunicados_visualizar: "Visualizar", comunicados_administrar: "Administrar" },
  "SLA": { sla: "Visualizar" },
  "Coletas": { coleta_visualizar: "Visualizar" },
  "Outros módulos existentes": { roleta: "Acessar roleta de prêmios" },
};

const ACOES: Record<string, Record<string, string>> = {
  usuarios: { visualizar: "usuarios_visualizar", criar: "usuarios_criar", editar: "usuarios_editar" },
  empresas: { visualizar: "empresas_visualizar", criar: "empresas_criar", editar: "empresas_editar" },
  financeiro: { visualizar: "financeiro_visualizar", administrar: "financeiro_administrar" },
  operacao: { visualizar: "operacao_visualizar", pesquisar: "operacao_pesquisar", editar_pacote: "operacao_editar_pacote" },
  devolucao: { visualizar: "devolucao_visualizar", administrar: "devolucao_administrar" },
  comunicados: { visualizar: "comunicados_visualizar", administrar: "comunicados_administrar" },
  sla: { visualizar: "sla" },
  coleta: { visualizar: "coleta_visualizar" },
};

const LEGADO: Record<string, Record<string, string[]>> = {
  usuarios: { visualizar: ["usuarios"], criar: ["usuarios"], editar: ["usuarios"] },
  empresas: { visualizar: ["empresas"], criar: ["empresas"], editar: ["empresas"] },
  financeiro: { visualizar: ["financeiro"], administrar: ["financeiro"] },
  operacao: { visualizar: ["finalizados"], pesquisar: ["pesquisa"], editar_pacote: ["editarPacote"] },
  devolucao: { visualizar: ["devolucao"], administrar: ["devolucao"] },
  comunicados: { visualizar: ["comunicados"], administrar: ["comunicados"] },
  coleta: { visualizar: ["coleta"] },
  sla: { visualizar: [] },
};

export type Permissoes = Record<string, unknown>;

export function permite(p: Permissoes, modulo: string, acao: string): boolean {
  const acoes = ACOES[modulo];
  const chave = acoes?.[acao];
  if (!chave) return false;
  if (Object.values(acoes).some((k) => k in p)) return p[chave] === true;
  return (LEGADO[modulo]?.[acao] ?? []).some((k) => p[k] === true);
}

export function permissoesParaEdicao(atual: Permissoes): Permissoes {
  const r: Permissoes = { ...atual };
  for (const [modulo, acoes] of Object.entries(ACOES)) {
    for (const [acao, chave] of Object.entries(acoes)) {
      if (!(chave in r)) r[chave] = permite(atual, modulo, acao);
    }
  }
  return r;
}

export function permissoesParaSalvar(atual: Permissoes): Permissoes {
  const r = permissoesParaEdicao(atual);
  const legado: Record<string, boolean> = {};
  for (const [modulo, acoes] of Object.entries(LEGADO)) {
    for (const [acao, chaves] of Object.entries(acoes)) {
      const ok = permite(r, modulo, acao);
      for (const k of chaves) legado[k] = (legado[k] ?? false) || ok;
    }
  }
  return { ...r, ...legado };
}
