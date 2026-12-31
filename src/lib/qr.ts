import { extractScannedCode } from "../services/packageTransferHid";

/** Preserva o QR RAW original somente se ele corresponder ao código do pacote. */
export function conteudoQr(raw: unknown, codigo: string): string {
  const texto = String(raw ?? "").trim();
  if (!texto || texto.length > 1000) return codigo;
  if (texto.startsWith("{")) {
    try {
      JSON.parse(texto);
    } catch {
      return codigo;
    }
  }
  return extractScannedCode(texto)?.code.toUpperCase() === codigo.toUpperCase() ? texto : codigo;
}
