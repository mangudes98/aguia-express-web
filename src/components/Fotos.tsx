// Seleção de fotos: arquivo do computador/celular ou webcam.
import { useEffect, useRef, useState } from "react";
import { Camera, ImagePlus, X } from "lucide-react";

export default function Fotos({ fotos, onChange, maximo = 4 }: { fotos: File[]; onChange: (f: File[]) => void; maximo?: number }) {
  const [camera, setCamera] = useState(false);
  const [erro, setErro] = useState("");
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!camera) return;
    let stream: MediaStream | null = null;
    let cancelado = false;
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: "environment" } })
      .then((s) => {
        if (cancelado) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch(() => { setErro("Não foi possível abrir a câmera."); setCamera(false); });
    return () => { cancelado = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [camera]);

  function capturar() {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    c.toBlob((b) => {
      if (b) onChange([...fotos, new File([b], `camera_${Date.now()}.jpg`, { type: "image/jpeg" })].slice(0, maximo));
      setCamera(false);
    }, "image/jpeg", 0.85);
  }

  return (
    <div className="ag-fotos">
      <div className="ag-linha">
        <label className="ag-btn">
          <ImagePlus size={15} /> Anexar foto
          <input type="file" accept="image/*" multiple hidden onChange={(e) => {
            onChange([...fotos, ...Array.from(e.target.files ?? [])].slice(0, maximo));
            e.target.value = "";
          }} />
        </label>
        <button type="button" className="ag-btn" onClick={() => { setErro(""); setCamera((c) => !c); }}>
          <Camera size={15} /> {camera ? "Fechar câmera" : "Usar câmera"}
        </button>
      </div>
      {erro && <div className="ag-aviso erro">{erro}</div>}
      {camera && (
        <div>
          <video ref={video} autoPlay playsInline muted className="ag-video" />
          <button type="button" className="ag-btn primario" onClick={capturar}>Capturar</button>
        </div>
      )}
      <div className="ag-linha">
        {fotos.map((f, i) => (
          <span key={`${f.name}-${i}`} className="ag-chip">
            {f.name}
            <button type="button" onClick={() => onChange(fotos.filter((_, j) => j !== i))} aria-label="Remover foto"><X size={13} /></button>
          </span>
        ))}
      </div>
    </div>
  );
}
