// Mesmas regras de occurrence_service.dart e occurrence_debit.dart do app.
// Os campos gravados precisam continuar iguais: o app e as regras do Firestore dependem deles.
import {
  arrayUnion, collection, deleteField, doc, runTransaction, serverTimestamp, Timestamp, updateDoc,
} from "firebase/firestore";
import { db } from "./firebase/firebase";
import { enviarFotos, Registro } from "../lib/dados";
import { permite, Permissoes } from "../lib/permissoes";
import { papelDe } from "../lib/acesso";

export const MODELO_ABERTO = "pacote_em_aberto";

export const MODELOS = [
  { id: MODELO_ABERTO, titulo: "PACOTE EM ABERTO",
    motivo: "Pacote passou do horário em aberto, sem baixa na plataforma",
    instrucoes: "O pacote passou do horário sem a baixa do assinante no sistema da plataforma. O débito do valor do pacote foi aplicado. Confira a etiqueta anexada." },
  { id: "devolucao", titulo: "DEVOLUÇÃO DO PACOTE",
    motivo: "Recuperação e devolução do pacote à base",
    instrucoes: "Devolva o pacote na base dentro do prazo informado. Se perdeu o pacote ou não conseguiu localizá-lo, descreva o que aconteceu e anexe evidências para análise do Operacional. A devolução só será concluída após o registro da entrega na base." },
  { id: "customer_says_not_received", titulo: "Cliente afirma que não recebeu",
    motivo: "Cliente afirma que não recebeu o pacote",
    instrucoes: "Responda às perguntas da apuração:\n1. Onde o pacote foi entregue?\n2. Para quem o pacote foi entregue?\n3. Você conseguiu contato com o cliente?\n4. O cliente confirmou o recebimento?\n5. Qual providência foi tomada?\n\nAnexos obrigatórios: comprovante de entrega, foto e demais evidências disponíveis. Se alguma evidência não existir, explique o motivo." },
  { id: "customer_reports_missing_item", titulo: "Cliente relata item faltando",
    motivo: "Cliente informa que recebeu o pacote com item faltando",
    instrucoes: "Responda às perguntas da apuração:\n1. Qual item ou volume o cliente informou que está faltando?\n2. A embalagem apresentava sinais de violação?\n3. A embalagem estava intacta no momento da entrega?\n4. O que foi verificado junto ao cliente?\n5. Qual providência foi tomada?\n\nAnexos obrigatórios: fotos da embalagem e demais evidências disponíveis. Se alguma evidência não existir, explique o motivo. Não abra embalagens lacradas sem autorização." },
  { id: "package_damaged", titulo: "Pacote chegou avariado ou quebrado",
    motivo: "Cliente relata que o pacote chegou avariado ou quebrado",
    instrucoes: "Responda às perguntas da apuração:\n1. O pacote ainda está com você ou já foi entregue?\n2. Qual é o dano apresentado no pacote?\n3. A embalagem estava danificada antes da entrega?\n4. O cliente recebeu o pacote mesmo com a avaria?\n\nAnexos obrigatórios: fotos da embalagem e do dano. Se alguma foto não puder ser feita, explique o motivo. Não descarte o pacote nem altere o status sem orientação do Operacional." },
  { id: "package_cancelled", titulo: "Pacote cancelado",
    motivo: "Pacote consta como cancelado",
    instrucoes: "PROCEDIMENTOS OBRIGATÓRIOS:\n1. Se o pacote ainda estiver com você, devolva-o imediatamente ao setor de Devolução.\n2. Se o pacote já tiver sido entregue ao cliente, volte ao endereço para retirar o produto ou o valor correspondente, conforme orientação do Operacional.\n\nATENÇÃO: ao responder, informe o resultado da devolução ou da retirada. Não encerre a ocorrência sem registrar o que foi realizado ou explicar por que não foi possível concluir." },
  { id: "missing_platform_baixa", titulo: "Falta de baixa na plataforma",
    motivo: "Falta registrar a baixa na plataforma da entrega",
    instrucoes: "Responda às perguntas e siga os procedimentos:\n1. A entrega foi realmente realizada?\n2. Retorne ao endereço da entrega para realizar a baixa corretamente na plataforma.\n3. Qual é o status atual do pacote?\n4. Caso não consiga realizar a baixa, qual mensagem de erro apareceu?\n\nSelecione a situação correspondente:\n• Baixa realizada.\n• Não foi possível fazer a baixa.\n• Entrega não concluída.\n\nAnexos obrigatórios: comprovante da baixa ou print do erro apresentado na plataforma. Se não conseguir anexar, explique o motivo." },
];

const ocRef = (id: string) => doc(db, "ocorrencias", id);
const pkRef = (id: string) => doc(db, "controle_codigos", id);
const minusculo = (v: unknown) => String(v ?? "").trim().toLowerCase();

function comprovante(pacote: Registro) {
  const { id: _id, historico: _h, ocorrenciaId: _o, ocorrenciaAberta: _a, statusOcorrencia: _s, ...resto } = pacote;
  return resto;
}

async function exigirPerfil(tx: any, email: string, financeiro = false) {
  const d = (await tx.get(doc(db, "usuarios", email))).data();
  const papel = papelDe(d?.tipo);
  if (!d || d.ativo === false || (papel !== "admin" && papel !== "operador")) {
    throw new Error("Somente um operador ou administrador pode alterar a ocorrência.");
  }
  if (financeiro && papel !== "admin" && !permite((d.permissoes ?? {}) as Permissoes, "financeiro", "administrar")) {
    throw new Error("Seu perfil não pode executar ações financeiras.");
  }
}

export type NovaOcorrencia = {
  pacote: Registro; modeloId: string; motivo: string; instrucoes: string;
  prazo: Date; valor: number | null; fotos: File[]; email: string;
};

export async function abrirOcorrencia(o: NovaOcorrencia) {
  const codigo = String(o.pacote.codigo || o.pacote.id).trim();
  const responsavel = minusculo(o.pacote.usuario);
  if (o.prazo <= new Date()) throw new Error("Escolha um prazo futuro.");
  if (!responsavel) throw new Error("O pacote não tem entregador responsável.");
  const ref = doc(collection(db, "ocorrencias"));
  const fotos = await enviarFotos(`ocorrencias/${ref.id}/abertura`, o.fotos);
  const pacoteRef = pkRef(o.pacote.id);
  await runTransaction(db, async (tx) => {
    await exigirPerfil(tx, o.email);
    const atual = await tx.get(pacoteRef);
    if (!atual.exists()) throw new Error("O pacote não foi encontrado.");
    if (atual.data().ocorrenciaAberta === true) throw new Error("Este pacote já possui uma ocorrência em aberto.");
    tx.set(ref, {
      codigo,
      packageDocumentId: o.pacote.id,
      empresa: String(o.pacote.empresa ?? ""),
      tipo: String(o.pacote.tipo ?? ""),
      raw: String(o.pacote.raw ?? ""),
      usuario: responsavel,
      usuarioNome: String(o.pacote.usuarioNome ?? ""),
      status: "OCORRENCIA",
      criadoPor: o.email,
      criadoEm: serverTimestamp(),
      prazoInicio: serverTimestamp(),
      cicloPrazo: 1,
      prazo: Timestamp.fromDate(o.prazo),
      ...(o.valor !== null ? { valorPacote: o.valor } : {}),
      motivo: o.motivo.trim(),
      instrucoesEntregador: o.instrucoes.trim(),
      modeloId: o.modeloId,
      fotosAbertura: fotos,
      fotosOperacional: [],
      fotosResolucao: [],
      comprovanteOriginal: comprovante(o.pacote),
    });
    tx.set(pacoteRef, {
      ocorrenciaId: ref.id,
      ocorrenciaAberta: true,
      statusOcorrencia: "OCORRENCIA",
      historico: arrayUnion({ status: "OCORRENCIA", dataHora: Timestamp.now(), ocorrenciaId: ref.id, usuario: o.email }),
    }, { merge: true });
  });
  return ref.id;
}

/** PACOTE EM ABERTO: nasce encerrada, com débito imediato. */
export async function registrarPacoteEmAberto(o: Omit<NovaOcorrencia, "prazo" | "modeloId"> & { transportadoraId: string }) {
  const codigo = String(o.pacote.codigo || o.pacote.id).trim();
  const usuario = minusculo(o.pacote.usuario);
  if (!usuario) throw new Error("O pacote não tem entregador responsável.");
  if (!o.transportadoraId) throw new Error("Selecione a transportadora.");
  if (!o.valor || Math.round(o.valor * 100) <= 0) throw new Error("Informe um valor maior que zero.");
  if (!o.fotos.length) throw new Error("Anexe a foto da etiqueta.");
  const valor = Math.round(o.valor * 100) / 100;
  const id = `aberto_${o.pacote.id}`;
  const fotos = await enviarFotos(`ocorrencias/${id}/abertura`, o.fotos);
  const movimento = doc(db, "ganhos", `ocorrencia_${id}`);
  const pacoteRef = pkRef(o.pacote.id);
  await runTransaction(db, async (tx) => {
    await exigirPerfil(tx, o.email, true);
    const existente = await tx.get(ocRef(id));
    const jaMovido = await tx.get(movimento);
    if (existente.exists() || jaMovido.exists()) throw new Error("Este pacote já teve o débito de pacote em aberto.");
    const atual = await tx.get(pacoteRef);
    if (!atual.exists()) throw new Error("O pacote não foi encontrado.");
    if (atual.data().ocorrenciaAberta === true) throw new Error("Este pacote já possui uma ocorrência em aberto.");
    if (minusculo(atual.data().usuario) !== usuario) throw new Error("O entregador do pacote mudou. Localize o pacote novamente.");
    const t = await tx.get(doc(db, "transportadoras", o.transportadoraId));
    if (!t.exists() || t.data().ativo === false) throw new Error("Selecione uma transportadora ativa.");
    const nome = String(t.data().nome || o.transportadoraId);
    const nota = `Pacote em aberto ${codigo}`;
    const data = Timestamp.now();
    tx.set(movimento, {
      usuario, tipo: "debito", valor, observacao: nota, data,
      transportadoraId: o.transportadoraId, transportadoraNome: nome,
      ocorrenciaId: id, criadoPor: o.email, criadoEm: serverTimestamp(),
    });
    tx.set(ocRef(id), {
      codigo, packageDocumentId: o.pacote.id,
      empresa: String(o.pacote.empresa ?? ""), tipo: String(o.pacote.tipo ?? ""), raw: String(o.pacote.raw ?? ""),
      usuario, usuarioNome: String(o.pacote.usuarioNome ?? ""),
      status: "RESOLVIDA", resultado: "EXTRAVIO", modeloId: MODELO_ABERTO,
      criadoPor: o.email, criadoEm: serverTimestamp(), resolvidaEm: serverTimestamp(), resolvidaPor: o.email,
      cicloPrazo: 1, aviso70Pendente: false, avisoVencidoPendente: false,
      valorPacote: valor, motivo: o.motivo.trim(), instrucoesEntregador: o.instrucoes.trim(),
      fotosAbertura: fotos, fotosOperacional: [], fotosResolucao: [],
      comprovanteOriginal: comprovante(o.pacote),
      extravio: { valor, data, transportadoraId: o.transportadoraId, transportadoraNome: nome, observacao: nota, ganhoId: movimento.id },
    });
    tx.update(pacoteRef, {
      ocorrenciaId: id, ocorrenciaAberta: false, statusOcorrencia: "RESOLVIDA", resultadoOcorrencia: "EXTRAVIO",
      ocorrenciaResolvidaEm: serverTimestamp(),
      historico: arrayUnion({ status: "OCORRENCIA_EXTRAVIO", dataHora: Timestamp.now(), ocorrenciaId: id, usuario: o.email }),
    });
  });
}

export async function aprovar(oc: Registro, email: string) {
  const esperado = oc.status; // OCORRENCIA ou ANALISE, como visto na tela
  const pacoteId = String(oc.packageDocumentId ?? "").trim();
  if (!pacoteId) throw new Error("A ocorrência não está vinculada ao documento do pacote.");
  await runTransaction(db, async (tx) => {
    await exigirPerfil(tx, email);
    const atual = (await tx.get(ocRef(oc.id))).data();
    if (!atual || atual.status !== esperado) throw new Error("A situação da ocorrência mudou. Atualize a tela.");
    const pacote = (await tx.get(pkRef(pacoteId))).data();
    if (!pacote) throw new Error("O pacote não foi encontrado.");
    if (pacote.ocorrenciaId !== oc.id) throw new Error("O pacote já está vinculado a outra ocorrência.");
    if (atual.modeloId === "devolucao" && (pacote.status !== "DEVOLVIDO" || pacote.localDevolucao !== "BASE")) {
      throw new Error("A ocorrência de devolução só pode ser resolvida após registrar a devolução na base.");
    }
    const agora = serverTimestamp();
    tx.update(ocRef(oc.id), {
      status: "RESOLVIDA", resultado: "SUCESSO", aprovadaEm: agora, aprovadaPor: email,
      resolvidaEm: agora, resolvidaPor: email, aviso70Pendente: false, avisoVencidoPendente: false,
    });
    tx.set(pkRef(pacoteId), {
      ocorrenciaAberta: false, statusOcorrencia: "RESOLVIDA", resultadoOcorrencia: "SUCESSO", ocorrenciaResolvidaEm: agora,
      historico: arrayUnion({ status: "OCORRENCIA_RESOLVIDA", dataHora: Timestamp.now(), ocorrenciaId: oc.id, usuario: email }),
    }, { merge: true });
  });
}

export async function reabrir(id: string, prazo: Date, email: string) {
  if (!(prazo > new Date())) throw new Error("O novo prazo precisa ser futuro.");
  await runTransaction(db, async (tx) => {
    await exigirPerfil(tx, email);
    const d = (await tx.get(ocRef(id))).data();
    if (!d) throw new Error("Ocorrência não encontrada.");
    const vencida = d.status === "OCORRENCIA" && d.prazo && d.prazo.toDate() <= new Date();
    if (d.status !== "ANALISE" && !vencida) throw new Error("A ocorrência precisa estar em análise ou vencida para reabrir.");
    const pacoteId = String(d.packageDocumentId ?? "").trim();
    if (!pacoteId) throw new Error("A ocorrência não está vinculada ao pacote.");
    const pacote = (await tx.get(pkRef(pacoteId))).data();
    if (!pacote || pacote.ocorrenciaId !== id) throw new Error("O vínculo do pacote com a ocorrência mudou.");
    const agora = Timestamp.now();
    const novo = Timestamp.fromDate(prazo);
    tx.update(ocRef(id), {
      status: "OCORRENCIA", prazo: novo, prazoInicio: serverTimestamp(), cicloPrazo: Number(d.cicloPrazo ?? 1) + 1,
      aviso70Pendente: true, avisoVencidoPendente: true, reabertaEm: serverTimestamp(), reabertaPor: email,
      historicoPrazos: arrayUnion({ prazoAnterior: d.prazo ?? null, novoPrazo: novo, data: agora, usuario: email }),
    });
    tx.update(pkRef(pacoteId), {
      ocorrenciaAberta: true, statusOcorrencia: "OCORRENCIA",
      historico: arrayUnion({ status: "OCORRENCIA_REABERTA", dataHora: agora, ocorrenciaId: id, usuario: email }),
    });
  });
}

export async function lancarExtravio(o: {
  id: string; valor: number | null; data: Date; transportadoraId: string; observacao: string; email: string;
}) {
  if (!o.transportadoraId) throw new Error("Selecione a transportadora.");
  if (!o.valor || Math.round(o.valor * 100) <= 0) throw new Error("Informe um valor maior que zero.");
  if (!(o.data >= new Date(2020, 0, 1) && o.data <= new Date(2100, 0, 1))) throw new Error("Informe uma data válida.");
  const valor = Math.round(o.valor * 100) / 100;
  const movimento = doc(db, "ganhos", `ocorrencia_${o.id}`);
  await runTransaction(db, async (tx) => {
    await exigirPerfil(tx, o.email, true);
    const d = (await tx.get(ocRef(o.id))).data();
    if (!d) throw new Error("Ocorrência não encontrada.");
    if (d.status === "RESOLVIDA" && d.resultado === "EXTRAVIO") return;
    if (d.status !== "OCORRENCIA" && d.status !== "ANALISE") throw new Error("A ocorrência precisa estar aberta ou em análise.");
    const usuario = String(d.usuario ?? "").trim();
    const pacoteId = String(d.packageDocumentId ?? "").trim();
    if (!usuario || !pacoteId) throw new Error("A ocorrência não tem entregador ou pacote vinculado.");
    const pacote = (await tx.get(pkRef(pacoteId))).data();
    const t = await tx.get(doc(db, "transportadoras", o.transportadoraId));
    const jaMovido = await tx.get(movimento);
    if (!pacote || pacote.ocorrenciaId !== o.id) throw new Error("O vínculo do pacote com a ocorrência mudou.");
    if (!t.exists() || t.data().ativo === false) throw new Error("Selecione uma transportadora ativa.");
    if (jaMovido.exists()) throw new Error("Esta ocorrência já possui um débito. Confira o lançamento.");
    const nome = String(t.data().nome || o.transportadoraId);
    const nota = o.observacao.trim();
    const data = Timestamp.fromDate(o.data);
    const agora = serverTimestamp();
    tx.set(movimento, {
      usuario, tipo: "debito", valor, observacao: `Extravio do pacote ${d.codigo ?? ""}${nota ? ` — ${nota}` : ""}`, data,
      transportadoraId: o.transportadoraId, transportadoraNome: nome, ocorrenciaId: o.id, criadoPor: o.email, criadoEm: agora,
    });
    tx.update(ocRef(o.id), {
      status: "RESOLVIDA", resultado: "EXTRAVIO", aviso70Pendente: false, avisoVencidoPendente: false,
      resolvidaEm: agora, resolvidaPor: o.email,
      extravio: { valor, data, transportadoraId: o.transportadoraId, transportadoraNome: nome, observacao: nota, ganhoId: movimento.id },
    });
    tx.update(pkRef(pacoteId), {
      ocorrenciaAberta: false, statusOcorrencia: "RESOLVIDA", resultadoOcorrencia: "EXTRAVIO", ocorrenciaResolvidaEm: agora,
      historico: arrayUnion({ status: "OCORRENCIA_EXTRAVIO", dataHora: Timestamp.now(), ocorrenciaId: o.id, usuario: o.email }),
    });
  });
}

export async function editar(o: {
  id: string; motivo: string; instrucoes: string; prazo: Date; valor: number | null; fotos: File[]; email: string;
}) {
  if (!o.motivo.trim() || !o.instrucoes.trim()) throw new Error("Preencha o motivo e as instruções.");
  const fotos = await enviarFotos(`ocorrencias/${o.id}/abertura`, o.fotos);
  await runTransaction(db, async (tx) => {
    await exigirPerfil(tx, o.email);
    const d = (await tx.get(ocRef(o.id))).data();
    if (!d || d.status !== "OCORRENCIA") throw new Error("Somente ocorrências abertas podem ser editadas.");
    // O campo da tela não tem segundos: compara por minuto.
    const mudou = !d.prazo || Math.floor(d.prazo.toMillis() / 60000) !== Math.floor(o.prazo.getTime() / 60000);
    if (mudou && o.prazo <= new Date()) throw new Error("O novo prazo precisa ser futuro.");
    tx.update(ocRef(o.id), {
      motivo: o.motivo.trim(),
      instrucoesEntregador: o.instrucoes.trim(),
      valorPacote: o.valor ?? deleteField(),
      atualizadoEm: serverTimestamp(),
      editadaPor: o.email,
      ...(fotos.length ? { fotosAbertura: arrayUnion(...fotos) } : {}),
      ...(mudou ? {
        prazo: Timestamp.fromDate(o.prazo), prazoInicio: serverTimestamp(), cicloPrazo: Number(d.cicloPrazo ?? 1) + 1,
        aviso70Pendente: true, avisoVencidoPendente: true,
      } : {}),
    });
  });
}

export async function apagar(id: string, email: string) {
  await runTransaction(db, async (tx) => {
    await exigirPerfil(tx, email);
    const d = (await tx.get(ocRef(id))).data();
    if (!d || d.status !== "OCORRENCIA") throw new Error("Somente ocorrências abertas podem ser apagadas.");
    const pacoteId = String(d.packageDocumentId ?? "").trim();
    if (!pacoteId) throw new Error("Pacote da ocorrência não informado.");
    const pacote = (await tx.get(pkRef(pacoteId))).data();
    if (pacote && pacote.ocorrenciaId === id) {
      tx.update(pkRef(pacoteId), {
        ocorrenciaId: deleteField(), ocorrenciaAberta: false, statusOcorrencia: deleteField(),
        historico: arrayUnion({ status: "OCORRENCIA_EXCLUIDA", ocorrenciaId: id, usuario: email, dataHora: Timestamp.now() }),
      });
    }
    tx.delete(ocRef(id));
  });
}

export async function anexarFotos(id: string, fotos: File[]) {
  if (!fotos.length) return;
  const urls = await enviarFotos(`ocorrencias/${id}/operacional`, fotos);
  await updateDoc(ocRef(id), { fotosOperacional: arrayUnion(...urls), atualizadoEm: serverTimestamp() });
}
