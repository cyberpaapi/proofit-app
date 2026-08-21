const DEFAULT_MAX_DIMENSION = 1800;
const DEFAULT_MAX_PIXELS = 2_200_000;
const DEFAULT_JPEG_QUALITY = 0.76;

type ExportMimeType = "image/jpeg" | "image/png";

export type OptimizedExportImage = {
  dataUrl: string;
  blob: Blob;
  buffer: ArrayBuffer;
  format: "JPEG" | "PNG";
  mimeType: ExportMimeType;
  width: number;
  height: number;
};

export const getRotatedDimensions = (width: number, height: number, rotation: number) => {
  const normalizedRotation = ((rotation % 360) + 360) % 360;
  return normalizedRotation === 90 || normalizedRotation === 270
    ? { width: height, height: width }
    : { width, height };
};

const loadImageElement = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    const timeout = window.setTimeout(() => reject(new Error("Image load timed out.")), 8000);
    img.onload = () => {
      window.clearTimeout(timeout);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error("Unable to load image."));
    };
    img.src = src;
  });

const canvasToBlob = (canvas: HTMLCanvasElement, mimeType: ExportMimeType, quality?: number) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
          return;
        }
        reject(new Error("Unable to encode image."));
      },
      mimeType,
      mimeType === "image/jpeg" ? quality : undefined
    );
  });

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
        return;
      }
      reject(new Error("Unable to read encoded image."));
    };
    reader.onerror = () => reject(new Error("Unable to read encoded image."));
    reader.readAsDataURL(blob);
  });

const getConstrainedDimensions = (
  width: number,
  height: number,
  maxDimension: number,
  maxPixels: number
) => {
  const byDimension = Math.min(1, maxDimension / Math.max(width, height));
  const byPixels = Math.min(1, Math.sqrt(maxPixels / Math.max(1, width * height)));
  const scale = Math.min(byDimension, byPixels);

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

const drawArrowAnnotation = (
  ctx: CanvasRenderingContext2D,
  color: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
) => {
  const headLength = 18;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(
    x2 - headLength * Math.cos(angle - Math.PI / 6),
    y2 - headLength * Math.sin(angle - Math.PI / 6)
  );
  ctx.lineTo(
    x2 - headLength * Math.cos(angle + Math.PI / 6),
    y2 - headLength * Math.sin(angle + Math.PI / 6)
  );
  ctx.closePath();
  ctx.fill();
};

const drawCircleAnnotation = (
  ctx: CanvasRenderingContext2D,
  color: string,
  radius: number
) => {
  ctx.strokeStyle = color;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.stroke();
};

export async function renderOptimizedReportImage(
  image: any,
  options?: {
    maxDimension?: number;
    maxPixels?: number;
    jpegQuality?: number;
    mimeType?: ExportMimeType;
  }
): Promise<OptimizedExportImage> {
  if (!image?.dataUrl) {
    throw new Error("Missing image data.");
  }

  const mimeType = options?.mimeType ?? "image/jpeg";
  const jpegQuality = options?.jpegQuality ?? DEFAULT_JPEG_QUALITY;
  const maxDimension = options?.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const maxPixels = options?.maxPixels ?? DEFAULT_MAX_PIXELS;
  const originalWidth = Number(image.originalWidth) || 400;
  const originalHeight = Number(image.originalHeight) || 300;
  const rotation = Number(image.rotation) || 0;
  const annotations = Array.isArray(image.annotations) ? image.annotations : [];

  const source = await loadImageElement(image.dataUrl);
  const baseCanvas = document.createElement("canvas");
  baseCanvas.width = originalWidth;
  baseCanvas.height = originalHeight;
  const baseCtx = baseCanvas.getContext("2d");

  if (!baseCtx) {
    throw new Error("Unable to prepare image.");
  }

  baseCtx.drawImage(source, 0, 0, originalWidth, originalHeight);

  annotations.forEach((annotation: any) => {
    baseCtx.save();
    baseCtx.translate(annotation.x || 0, annotation.y || 0);
    baseCtx.rotate(((annotation.rotation || 0) * Math.PI) / 180);
    baseCtx.scale(annotation.scaleX || 1, annotation.scaleY || 1);

    if (annotation.type === "arrow") {
      drawArrowAnnotation(baseCtx, annotation.color || "#ef4444", 0, 0, 100, 100);
    } else if (annotation.type === "text") {
      baseCtx.fillStyle = annotation.color || "#ef4444";
      baseCtx.font = `${annotation.fontSize || 24}px sans-serif`;
      baseCtx.textBaseline = "top";
      baseCtx.fillText(annotation.text || "", 0, 0);
    } else if (annotation.type === "circle") {
      drawCircleAnnotation(baseCtx, annotation.color || "#ef4444", Number(annotation.radius) || 45);
    }

    baseCtx.restore();
  });

  const rotated = getRotatedDimensions(originalWidth, originalHeight, rotation);
  const outputCanvas = document.createElement("canvas");
  outputCanvas.width = rotated.width;
  outputCanvas.height = rotated.height;
  const outputCtx = outputCanvas.getContext("2d");

  if (!outputCtx) {
    throw new Error("Unable to rotate image.");
  }

  outputCtx.save();
  outputCtx.translate(rotated.width / 2, rotated.height / 2);
  outputCtx.rotate((rotation * Math.PI) / 180);
  outputCtx.drawImage(baseCanvas, -originalWidth / 2, -originalHeight / 2, originalWidth, originalHeight);
  outputCtx.restore();

  const constrained = getConstrainedDimensions(rotated.width, rotated.height, maxDimension, maxPixels);
  const finalCanvas =
    constrained.width === rotated.width && constrained.height === rotated.height
      ? outputCanvas
      : document.createElement("canvas");

  if (finalCanvas !== outputCanvas) {
    finalCanvas.width = constrained.width;
    finalCanvas.height = constrained.height;
    const finalCtx = finalCanvas.getContext("2d");
    if (!finalCtx) {
      throw new Error("Unable to resize image.");
    }
    finalCtx.drawImage(outputCanvas, 0, 0, constrained.width, constrained.height);
  }

  const blob = await canvasToBlob(finalCanvas, mimeType, jpegQuality);
  const dataUrl = await blobToDataUrl(blob);

  return {
    dataUrl,
    blob,
    buffer: await blob.arrayBuffer(),
    format: mimeType === "image/png" ? "PNG" : "JPEG",
    mimeType,
    width: finalCanvas.width,
    height: finalCanvas.height,
  };
}
