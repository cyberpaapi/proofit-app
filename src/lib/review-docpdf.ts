import { normalizeConditionLabels, normalizeCoverPage } from "@/lib/report-storage";
import { REPORT_CLOSING_PAGE_IMAGE_SRC, REPORT_DISCLAIMER_PAGE_IMAGE_SRC } from "@/lib/report-assets";
import { getRotatedDimensions, renderOptimizedReportImage } from "@/lib/export-image";
import {
  parseRichTextBlocks,
  plainTextToRichText,
  richTextToPlainText,
  type RichTextBlock,
  type RichTextRun,
  type RichTextTableCell,
} from "@/lib/rich-text";

const sanitizePdfText = (text: string | undefined) => {
  if (!text) return "";

  const replacements: Array<[RegExp, string]> = [
    [/\u00a0/g, " "],
    [/[\u200b-\u200d\uFEFF]/g, ""],
    [/[\u2018\u2019\u2032]/g, "'"],
    [/[\u201C\u201D\u2033]/g, '"'],
    [/[\u2013\u2014\u2212]/g, "-"],
    [/\u2026/g, "..."],
    [/\u2022/g, "-"],
  ];

  let normalized = text;
  replacements.forEach(([pattern, value]) => {
    normalized = normalized.replace(pattern, value);
  });

  normalized = normalized.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  normalized = normalized.replace(/[^\x09\x0A\x0D\x20-\x7E]/g, "");
  return normalized;
};

const stripStars = (text: string | undefined) => sanitizePdfText(text).replace(/\*/g, "");

const colorNameToHex = (value: "green" | "yellow" | "red") => {
  if (value === "green") return "#16a34a";
  if (value === "yellow") return "#ca8a04";
  return "#dc2626";
};

const wrapWords = (text: string, wordsPerLine: number) =>
  sanitizePdfText(text)
    .split(/\s+/)
    .filter(Boolean)
    .reduce<string[]>((lines, word, index) => {
      const lineIndex = Math.floor(index / wordsPerLine);
      lines[lineIndex] = lines[lineIndex] ? `${lines[lineIndex]} ${word}` : word;
      return lines;
    }, []);

const MIN_IMAGE_DISPLAY_SCALE = 0.45;
const MAX_IMAGE_DISPLAY_SCALE = 1;
const LEGACY_IMAGE_BASE_WIDTH = 300;

const getImageDisplayScale = (image: any) => {
  const legacyScale =
    typeof image?.displayScale === "number"
      ? image.displayScale
      : typeof image?.width === "number"
        ? image.width / LEGACY_IMAGE_BASE_WIDTH
        : 1;

  return Math.min(MAX_IMAGE_DISPLAY_SCALE, Math.max(MIN_IMAGE_DISPLAY_SCALE, legacyScale));
};

export async function generateStructuredPdf(
  reportData: any,
  branding: any,
  onComplete?: () => void,
  options?: { download?: boolean; fileName?: string }
) {
  const { default: jsPDF } = await import("jspdf");
  const { saveAs } = await import("file-saver");
  const renderedImageCache = new Map<string, Promise<{ dataUrl: string; format: "PNG" | "JPEG"; width: number; height: number }>>();

  const MARGIN = 15;
  const PAGE_W = 210;
  const PAGE_H = 297;
  const CONTENT_W = PAGE_W - MARGIN * 2;
  const HEADER_LINE_Y = 20;
  const CONTENT_START_Y = 28;
  const FOOTER_LINE_Y = PAGE_H - 12;
  const FOOTER_TEXT_Y = PAGE_H - 7;
  const CONTENT_END_Y = FOOTER_LINE_Y - 4;
  const ORANGE: [number, number, number] = [249, 115, 22];
  const ORANGE_LIGHT: [number, number, number] = [255, 237, 213];
  const ORANGE_FAINT: [number, number, number] = [254, 215, 170];
  const SLATE: [number, number, number] = [71, 85, 105];
  const BLACK: [number, number, number] = [0, 0, 0];
  const conditionLabels = normalizeConditionLabels(reportData.conditionLabels);
  const logoScale = branding.logoScale ?? 1;
  const watermarkScale = branding.watermarkScale ?? 1;

  const loadImageElement = (dataUrl: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      const timeout = window.setTimeout(() => reject(new Error("Image load timed out.")), 8000);
      img.onload = () => {
        window.clearTimeout(timeout);
        resolve(img);
      };
      img.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("Unable to load branding image."));
      };
      img.src = dataUrl;
    });

  const preparePdfImage = async (
    dataUrl: string | undefined,
    opacity = 1,
    options?: {
      preferJpeg?: boolean;
      jpegQuality?: number;
      maxDimension?: number;
      maxPixels?: number;
    }
  ) => {
    if (!dataUrl) return null;
    const image = await loadImageElement(dataUrl);

    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    const maxDimension = options?.maxDimension ?? 2200;
    const maxPixels = options?.maxPixels ?? 3_200_000;
    const scale = Math.min(
      1,
      maxDimension / Math.max(sourceWidth, sourceHeight),
      Math.sqrt(maxPixels / Math.max(1, sourceWidth * sourceHeight))
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(sourceWidth * scale));
    canvas.height = Math.max(1, Math.round(sourceHeight * scale));
    const ctx = canvas.getContext("2d");

    if (!ctx) return null;

    if (options?.preferJpeg) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    } else {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    ctx.globalAlpha = opacity;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    const format = options?.preferJpeg ? "JPEG" : "PNG";
    const mimeType = options?.preferJpeg ? "image/jpeg" : "image/png";

    return {
      dataUrl: canvas.toDataURL(mimeType, options?.jpegQuality ?? 0.86),
      format: format as "PNG" | "JPEG",
      width: canvas.width,
      height: canvas.height,
    };
  };

  const safePreparePdfImage = async (
    dataUrl: string | undefined,
    opacity = 1,
    options?: Parameters<typeof preparePdfImage>[2]
  ) => {
    try {
      return await preparePdfImage(dataUrl, opacity, options);
    } catch {
      return null;
    }
  };

  const fitImage = (width: number, height: number, maxWidth: number, maxHeight: number) => {
    const scale = Math.min(maxWidth / width, maxHeight / height);
    return {
      width: width * scale,
      height: height * scale,
    };
  };

  const renderImageWithAnnotations = (image: any) => {
    const cacheKey = image.id || image.dataUrl;
    const cached = renderedImageCache.get(cacheKey);
    if (cached) return cached;

    const task = renderOptimizedReportImage(image, {
      mimeType: "image/jpeg",
      jpegQuality: 0.76,
      maxDimension: 1800,
      maxPixels: 2_200_000,
    });

    renderedImageCache.set(cacheKey, task);
    return task;
  };

  const cssColorToRgb = (color: string | undefined, fallback: [number, number, number]) => {
    if (!color) return fallback;

    const probe = document.createElement("span");
    probe.style.color = color;
    const normalized = probe.style.color;

    const rgbMatch = normalized.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (rgbMatch) {
      return [
        Number(rgbMatch[1]),
        Number(rgbMatch[2]),
        Number(rgbMatch[3]),
      ] as [number, number, number];
    }

    const hexMatch = normalized.match(/^#([0-9a-f]{6})$/i);
    if (hexMatch) {
      const hex = hexMatch[1];
      return [
        Number.parseInt(hex.slice(0, 2), 16),
        Number.parseInt(hex.slice(2, 4), 16),
        Number.parseInt(hex.slice(4, 6), 16),
      ] as [number, number, number];
    }

    return fallback;
  };

  const getConditionMeta = (condition: string | undefined) => {
    if (condition === "fail") {
      return {
        color: cssColorToRgb(colorNameToHex(conditionLabels.fail.color), [220, 38, 38]),
        label: conditionLabels.fail.label,
        icon: "major" as const,
      };
    }

    if (condition === "maintenance") {
      return {
        color: cssColorToRgb(colorNameToHex(conditionLabels.maintenance.color), [217, 119, 6]),
        label: conditionLabels.maintenance.label,
        icon: "minor" as const,
      };
    }

    return {
      color: cssColorToRgb(colorNameToHex(conditionLabels.pass.color), [22, 163, 74]),
      label: conditionLabels.pass.label,
      icon: "pass" as const,
    };
  };

  const coverPage = normalizeCoverPage(reportData.coverPage, {
    title: "Home Inspection Report",
    inspectedOn: reportData?.inspectionDate,
    inspectedBy: reportData?.info?.inspector,
    address: reportData?.propertyAddress,
  });
  const coverTitleX = ((coverPage.titleXPercent ?? 50) / 100) * PAGE_W;
  const coverTitleY = ((coverPage.titleYPercent ?? 18) / 100) * PAGE_H;
  const coverTitleFontSize = coverPage.titleFontSize ?? 24;
  const coverDetailsX = ((coverPage.detailsXPercent ?? 50) / 100) * PAGE_W;
  const requestedCoverImageX = ((coverPage.imageXPercent ?? 27) / 100) * PAGE_W;
  const coverImageY = ((coverPage.imageYPercent ?? 21) / 100) * PAGE_H;
  const requestedCoverImageW = ((coverPage.imageWidthPercent ?? 46) / 100) * PAGE_W;
  const requestedCoverImageH = ((coverPage.imageHeightPercent ?? 28) / 100) * PAGE_H;
  const coverImageX = Math.min(Math.max(8, requestedCoverImageX), PAGE_W - 18);
  const coverImageW = Math.min(requestedCoverImageW, PAGE_W - coverImageX - 8);
  const coverImageH = Math.min(requestedCoverImageH, PAGE_H - coverImageY - 28);
  const coverDetailsY = ((coverPage.detailsYPercent ?? 84) / 100) * PAGE_H;
  const headerAddress = stripStars(reportData.propertyAddress || coverPage.address || "Not specified");

  const [logoAsset, watermarkAsset, coverTemplateAsset, coverImageAsset, disclaimerPageAsset, closingPageAsset] = await Promise.all([
    safePreparePdfImage(branding.logoDataUrl, 1, { maxDimension: 1200, maxPixels: 1_000_000 }),
    safePreparePdfImage(branding.watermarkDataUrl, branding.watermarkOpacity ?? 0.1, { maxDimension: 1600, maxPixels: 1_800_000 }),
    safePreparePdfImage("/cover-template.png", 1, { preferJpeg: true, jpegQuality: 0.88, maxDimension: 2000, maxPixels: 3_000_000 }),
    safePreparePdfImage(coverPage.masterImageDataUrl, 1, { preferJpeg: true, jpegQuality: 0.82, maxDimension: 1800, maxPixels: 2_200_000 }),
    safePreparePdfImage(REPORT_DISCLAIMER_PAGE_IMAGE_SRC, 1, { preferJpeg: true, jpegQuality: 0.9, maxDimension: 2200, maxPixels: 3_600_000 }),
    safePreparePdfImage(REPORT_CLOSING_PAGE_IMAGE_SRC, 1, { preferJpeg: true, jpegQuality: 0.88, maxDimension: 2000, maxPixels: 3_000_000 }),
  ]);

  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  let y = CONTENT_START_Y;
  const getPage = () => (doc as any).internal.getCurrentPageInfo().pageNumber;
  const lineHeightForSize = (size: number) => size * 0.352778 * 1.45;
  let currentSectionHeader: string | null = null;
  let currentElementHeader: { name: string; condition: string | undefined } | null = null;
  let imageCounter = 0;
  const contentPageNumbers = new Set<number>();
  const selectPage = (pageNumber: number) => {
    if (getPage() !== pageNumber) doc.setPage(pageNumber);
  };

  const renderContentPageChrome = (pageNumber: number) => {
    selectPage(pageNumber);
    contentPageNumbers.add(pageNumber);

    if (watermarkAsset) {
      const watermarkBox = fitImage(
        watermarkAsset.width,
        watermarkAsset.height,
        CONTENT_W * 0.7 * watermarkScale,
        PAGE_H * 0.42 * watermarkScale
      );
      const watermarkX = (PAGE_W - watermarkBox.width) / 2;
      const watermarkY = (PAGE_H - watermarkBox.height) / 2;
      doc.addImage(
        watermarkAsset.dataUrl,
        watermarkAsset.format,
        watermarkX,
        watermarkY,
        watermarkBox.width,
        watermarkBox.height
      );
    }
    renderContentPageFrame(pageNumber);
  };

  const renderContentPageFrame = (pageNumber: number) => {
    selectPage(pageNumber);
    doc.setLineWidth(0.6);
    doc.setDrawColor(...ORANGE);
    doc.line(MARGIN, HEADER_LINE_Y, PAGE_W - MARGIN, HEADER_LINE_Y);
    doc.setDrawColor(...ORANGE);
    doc.line(MARGIN, FOOTER_LINE_Y, PAGE_W - MARGIN, FOOTER_LINE_Y);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...SLATE);
    const headerLines = doc.splitTextToSize(sanitizePdfText(headerAddress), CONTENT_W - (logoAsset ? 42 : 0));
    doc.text(headerLines.slice(0, 2), MARGIN, 12.5);

    if (logoAsset) {
      const logoBox = fitImage(logoAsset.width, logoAsset.height, 34 * logoScale, 16 * logoScale);
      doc.addImage(
        logoAsset.dataUrl,
        logoAsset.format,
        PAGE_W - MARGIN - logoBox.width,
        10,
        logoBox.width,
        logoBox.height
      );
    }
  };

  const repeatContinuationContext = () => {
    void currentSectionHeader;
    void currentElementHeader;
  };

  const ensureSpace = (need: number) => {
    if (y + need > CONTENT_END_Y) {
      doc.addPage();
      renderContentPageChrome(getPage());
      y = CONTENT_START_Y;
      repeatContinuationContext();
    }
  };

  const addText = (
    text: string,
    size: number,
    opts: {
      bold?: boolean;
      italic?: boolean;
      color?: [number, number, number];
      indent?: number;
      gap?: number;
      align?: "left" | "center" | "right";
    } = {}
  ) => {
    const { bold = false, italic = false, color = SLATE, indent = 0, gap = 1.5, align = "left" } = opts;
    doc.setFontSize(size);
    doc.setFont("helvetica", bold && italic ? "bolditalic" : bold ? "bold" : italic ? "italic" : "normal");
    doc.setTextColor(...color);
    const safeText = sanitizePdfText(text);
    const availableWidth = Math.max(12, align === "left" ? CONTENT_W - indent : CONTENT_W - indent * 2);
    const lines: string[] = doc.splitTextToSize(safeText, availableWidth);
    const lineH = lineHeightForSize(size);
    for (const line of lines) {
      ensureSpace(lineH);
      const x = align === "center" ? PAGE_W / 2 : align === "right" ? PAGE_W - MARGIN - indent : MARGIN + indent;
      if (align === "left") {
        doc.text(line, x, y);
      } else {
        doc.text(line, x, y, { align });
      }
      y += lineH;
    }
    y += gap;
  };

  const addSectionHeading = (text: string) => {
    addText(text, sectionHeadingFontSize, { bold: true, color: [20, 20, 20], align: "center", gap: 4 });
  };

  const drawHR = (color: [number, number, number] = ORANGE) => {
    ensureSpace(5);
    doc.setDrawColor(...color);
    doc.setLineWidth(0.45);
    doc.line(MARGIN, y, PAGE_W - MARGIN, y);
    y += 5;
  };

  const drawStatusIcon = (
    x: number,
    centerY: number,
    condition: string | undefined,
    size: "sm" | "md" = "md"
  ) => {
    const meta = getConditionMeta(condition);
    const radius = size === "sm" ? 1.9 : 2.25;
    const centerX = x + radius;

    if (meta.icon === "pass") {
      doc.setFillColor(...meta.color);
      doc.circle(centerX, centerY, radius, "F");
      doc.setDrawColor(255, 255, 255);
      doc.setLineWidth(size === "sm" ? 0.55 : 0.7);
      doc.line(centerX - radius * 0.55, centerY, centerX - radius * 0.18, centerY + radius * 0.38);
      doc.line(centerX - radius * 0.18, centerY + radius * 0.38, centerX + radius * 0.6, centerY - radius * 0.48);
      return;
    }

    doc.setFillColor(...meta.color);
    doc.circle(centerX, centerY, radius, "F");
    doc.setDrawColor(255, 255, 255);
    doc.setFillColor(255, 255, 255);

    if (meta.icon === "minor") {
      doc.setLineWidth(size === "sm" ? 0.55 : 0.7);
      doc.line(centerX - radius * 0.7, centerY, centerX + radius * 0.7, centerY);
      return;
    }

    doc.setLineWidth(size === "sm" ? 0.55 : 0.7);
    doc.line(centerX, centerY - radius * 0.8, centerX, centerY + radius * 0.15);
    doc.circle(centerX, centerY + radius * 0.6, size === "sm" ? 0.18 : 0.22, "F");
  };

  const addStatusHeading = (text: string, condition: string | undefined) => {
    const meta = getConditionMeta(condition);
    const iconWidth = 5.4;
    const textGap = 2.4;
    const textX = MARGIN + iconWidth + textGap;
    const lines: string[] = doc.splitTextToSize(sanitizePdfText(text), CONTENT_W - iconWidth - textGap);
    const lineH = lineHeightForSize(11);
    const textBlockHeight = lines.length * lineH;
    const blockHeight = Math.max(textBlockHeight, iconWidth);
    ensureSpace(blockHeight + 3);
    drawStatusIcon(MARGIN, y + 2.6, condition, "md");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(...meta.color);

    let textY = y + 4;
    for (const line of lines) {
      doc.text(line, textX, textY);
      textY += lineH;
    }

    y += blockHeight + 1.5;
  };

  const drawCenteredCoverLine = (
    label: string,
    value: string,
    centerX: number,
    lineY: number
  ) => {
    doc.setFontSize(11);
    doc.setFont("helvetica", "bold");
    const labelText = sanitizePdfText(label);
    const separatorText = " - ";
    const labelWidth = doc.getTextWidth(labelText);

    doc.setFont("helvetica", "normal");
    const valueText = sanitizePdfText(value) || "-";
    const separatorWidth = doc.getTextWidth(separatorText);
    const valueWidth = doc.getTextWidth(valueText);
    const startX = centerX - ((labelWidth + separatorWidth + valueWidth) / 2);

    doc.setFont("helvetica", "bold");
    doc.text(labelText, startX, lineY);
    doc.setFont("helvetica", "normal");
    doc.text(`${separatorText}${valueText}`, startX + labelWidth, lineY);
  };

  const estimateStatusHeadingHeight = (text: string) => {
    const iconWidth = 5.4;
    const textGap = 2.4;
    const lines: string[] = doc.splitTextToSize(sanitizePdfText(text), CONTENT_W - iconWidth - textGap);
    const lineH = lineHeightForSize(11);
    return Math.max(lines.length * lineH, iconWidth) + 1.5;
  };

  const tokenizeRichTextRuns = (runs: RichTextRun[]) => {
    const tokens: Array<RichTextRun & { newline?: boolean }> = [];

    runs.forEach((run) => {
      const segments = sanitizePdfText(run.text).replace(/\r/g, "").split(/(\n)/);
      segments.forEach((segment) => {
        if (!segment) return;

        if (segment === "\n") {
          tokens.push({ ...run, text: "", newline: true });
          return;
        }

        const parts = segment.split(/(\s+)/).filter((part) => part.length > 0);
        parts.forEach((part) => tokens.push({ ...run, text: part }));
      });
    });

    // Strip trailing newline tokens — a trailing <br> in HTML would otherwise
    // produce an extra blank line at the end of every paragraph in the PDF.
    while (tokens.length > 0 && tokens[tokens.length - 1].newline) {
      tokens.pop();
    }

    return tokens;
  };

  const setRunStyle = (run: Partial<RichTextRun>, defaultSize: number, defaultColor: [number, number, number]) => {
    const color = cssColorToRgb(run.color, defaultColor);
    const fontSize = run.fontSize || defaultSize;
    doc.setFontSize(fontSize);
    doc.setFont("helvetica", run.bold ? "bold" : "normal");
    doc.setTextColor(...color);
    return { color, fontSize };
  };

  const blocksToPlainTextForPdf = (blocks: RichTextBlock[]): string =>
    blocks
      .map((block) => {
        if (block.type === "table") {
          return (block.rows || [])
            .map((row) =>
              row
                .map((cell) => blocksToPlainTextForPdf(cell.blocks).trim())
                .filter(Boolean)
                .join(" | ")
            )
            .filter(Boolean)
            .join("\n");
        }

        const text = sanitizePdfText((block.runs || []).map((run) => run.text).join("")).replace(/\n+/g, "\n").trim();
        if (!text) return "";
        return block.type === "bullet" ? `- ${text}` : text;
      })
      .filter(Boolean)
      .join("\n");

  const normalizeComparablePdfText = (text: string) =>
    sanitizePdfText(text).replace(/\s+/g, " ").trim();

  const hasRenderableRichTextBlocks = (blocks: RichTextBlock[]) =>
    blocks.some((block) => {
      if (block.type === "table") {
        return (block.rows || []).some((row) =>
          row.some((cell) => normalizeComparablePdfText(blocksToPlainTextForPdf(cell.blocks)).length > 0)
        );
      }

      return (block.runs || []).some((run) => normalizeComparablePdfText(run.text).length > 0);
    });

  const addRichTextBlocks = (
    blocks: RichTextBlock[],
    opts: {
      defaultSize?: number;
      defaultColor?: [number, number, number];
      defaultAlign?: "left" | "center" | "right" | "justify";
      indent?: number;
      gap?: number;
    } = {}
  ) => {
    const { defaultSize = 14, defaultColor = BLACK, defaultAlign = "justify", indent = 0, gap = 1.8 } = opts;

    const drawTableBlock = (rows: RichTextTableCell[][]) => {
      if (!rows.length) return;

      const columnCount = Math.max(...rows.map((row) => row.length));
      if (columnCount <= 0) return;

      const cellWidth = (CONTENT_W - indent) / columnCount;
      const paddingX = 2;
      const paddingY = 2.6;

      rows.forEach((row) => {
        const preparedCells = Array.from({ length: columnCount }, (_, index) => row[index]);
        const rowCells = preparedCells.map((cell) => {
          const text = cell ? blocksToPlainTextForPdf(cell.blocks).trim() : "";
          doc.setFont("helvetica", cell?.isHeader ? "bold" : "normal");
          doc.setFontSize(defaultSize);
          const lines = text
            ? doc.splitTextToSize(text, Math.max(10, cellWidth - paddingX * 2))
            : [""];
          return { cell, lines };
        });

        const rowHeight = Math.max(
          10,
          ...rowCells.map(({ lines }) => lines.length * lineHeightForSize(defaultSize) + paddingY * 2)
        );

        ensureSpace(rowHeight);
        let cellX = MARGIN + indent;

        rowCells.forEach(({ cell, lines }) => {
          if (cell?.isHeader) {
            doc.setFillColor(...ORANGE_LIGHT);
            doc.setDrawColor(...ORANGE);
            doc.rect(cellX, y, cellWidth, rowHeight, "FD");
          } else {
            doc.setDrawColor(...ORANGE_FAINT);
            doc.rect(cellX, y, cellWidth, rowHeight, "S");
          }

          doc.setFont("helvetica", cell?.isHeader ? "bold" : "normal");
          doc.setFontSize(defaultSize);
          doc.setTextColor(...defaultColor);
          lines.forEach((line, lineIndex) => {
            doc.text(
              line,
              cellX + paddingX,
              y + paddingY + lineHeightForSize(defaultSize) * (lineIndex + 0.8)
            );
          });

          cellX += cellWidth;
        });

        y += rowHeight;
      });

      y += gap + 4;
    };

    blocks.forEach((block) => {
      if (block.type === "table") {
        drawTableBlock(block.rows || []);
        return;
      }

      const tokens = tokenizeRichTextRuns(block.runs || []);
      const bulletOffset = block.type === "bullet" ? 4 : 0;
      const textAlign = block.align || defaultAlign;
      const maxWidth = Math.max(
        12,
        textAlign === "left" || textAlign === "justify" ? CONTENT_W - indent - bulletOffset : CONTENT_W - indent * 2
      );
      let firstLine = true;
      let lineTokens: RichTextRun[] = [];
      let lineWidth = 0;
      let lineHeight = lineHeightForSize(defaultSize);

      const flushLine = (allowJustify = false) => {
        if (lineTokens.length === 0 && !firstLine) {
          ensureSpace(lineHeight);
          y += lineHeight;
          firstLine = false;
          return;
        }

        ensureSpace(lineHeight);
        // Strip trailing whitespace tokens before measuring/justifying so that
        // only inter-word gaps are stretched (trailing spaces must not inflate
        // justifySpaces nor contribute to lineWidth for the justify calculation).
        const visibleTokens = [...lineTokens];
        let visibleWidth = lineWidth;
        while (visibleTokens.length > 0 && !visibleTokens[visibleTokens.length - 1].text.trim()) {
          visibleWidth -= doc.getTextWidth(visibleTokens[visibleTokens.length - 1].text);
          visibleTokens.pop();
        }
        const bulletX = MARGIN + indent;
        let x = MARGIN + indent + bulletOffset;
        if (textAlign === "center") x = PAGE_W / 2 - visibleWidth / 2;
        if (textAlign === "right") x = PAGE_W - MARGIN - indent - visibleWidth;
        const justifySpaces = allowJustify
          ? visibleTokens.filter((token) => token.text.trim().length === 0).length
          : 0;
        const justifyExtra = justifySpaces > 0 ? (maxWidth - visibleWidth) / justifySpaces : 0;

        if (block.type === "bullet" && firstLine) {
          doc.setFontSize(defaultSize);
          doc.setFont("helvetica", "normal");
          doc.setTextColor(...defaultColor);
          doc.text("-", bulletX, y);
        }

        visibleTokens.forEach((token) => {
          const { color, fontSize } = setRunStyle(token, defaultSize, defaultColor);
          doc.text(token.text, x, y);
          const width = doc.getTextWidth(token.text);

          if (token.underline) {
            doc.setDrawColor(...color);
            doc.setLineWidth(0.2);
            const underlineY = y + Math.max(0.5, fontSize * 0.352778 * 0.2);
            doc.line(x, underlineY, x + width, underlineY);
          }

          x += width + (token.text.trim().length === 0 ? justifyExtra : 0);
        });

        y += lineHeight;
        lineTokens = [];
        lineWidth = 0;
        lineHeight = lineHeightForSize(defaultSize);
        firstLine = false;
      };

      tokens.forEach((token) => {
        if (token.newline) {
          flushLine();
          return;
        }

        if (!token.text.trim() && lineTokens.length === 0) return;

        const { fontSize } = setRunStyle(token, defaultSize, defaultColor);
        const tokenWidth = doc.getTextWidth(token.text);
        const nextLineHeight = Math.max(lineHeight, lineHeightForSize(fontSize));

        if (lineTokens.length > 0 && lineWidth + tokenWidth > maxWidth && token.text.trim()) {
          flushLine(textAlign === "justify");
          if (!token.text.trim()) return;
        }

        lineTokens.push(token);
        lineWidth += tokenWidth;
        lineHeight = nextLineHeight;
      });

      if (lineTokens.length > 0 || firstLine) flushLine();
      y += gap;
    });
  };

  const addRichTextValue = (
    value: string | undefined,
    fallbackText: string,
    opts?: {
      defaultSize?: number;
      defaultColor?: [number, number, number];
      defaultAlign?: "left" | "center" | "right" | "justify";
      indent?: number;
      gap?: number;
    }
  ) => {
    const source = value && value.trim() ? value : plainTextToRichText(fallbackText);
    const parsedBlocks = parseRichTextBlocks(source);
    const sourcePlainText = normalizeComparablePdfText(richTextToPlainText(source) || fallbackText || "");
    const parsedPlainText = normalizeComparablePdfText(blocksToPlainTextForPdf(parsedBlocks));
    const shouldFallbackToPlainText =
      sourcePlainText.length > 0 &&
      (
        !hasRenderableRichTextBlocks(parsedBlocks) ||
        parsedPlainText.length === 0 ||
        parsedPlainText.length < Math.max(12, Math.floor(sourcePlainText.length * 0.6))
      );

    if (shouldFallbackToPlainText) {
      addRichTextBlocks(parseRichTextBlocks(plainTextToRichText(sourcePlainText)), opts);
      return;
    }

    addRichTextBlocks(parsedBlocks, opts);
  };

  const truncateTextToWidth = (text: string, maxWidth: number) => {
    if (!text) return "";
    const safeText = sanitizePdfText(text);
    if (doc.getTextWidth(safeText) <= maxWidth) return safeText;

    let truncated = safeText;
    while (truncated.length > 0 && doc.getTextWidth(`${truncated}...`) > maxWidth) {
      truncated = truncated.slice(0, -1);
    }

    return truncated ? `${truncated}...` : "";
  };

  const drawImageGrid = async (images: any[]) => {
    const imagesPerLine = Math.min(4, Math.max(1, Number(reportData.imagesPerLine) || 2));
    const gap = 4;
    const cellWidth = (CONTENT_W - gap * (imagesPerLine - 1)) / imagesPerLine;
    const maxImageHeight = imagesPerLine === 1 ? 110 : imagesPerLine === 2 ? 78 : imagesPerLine === 3 ? 62 : 48;
    let row: { dataUrl: string; format: "PNG" | "JPEG"; width: number; height: number; label: string }[] = [];

    const flushRow = () => {
      if (row.length === 0) return;
      const rowHeight = Math.max(...row.map((item) => item.height + (item.label ? 8 : 0)));
      ensureSpace(rowHeight + 4);

      row.forEach((item, index) => {
        const cellX = MARGIN + index * (cellWidth + gap);
        const x = cellX + ((cellWidth - item.width) / 2);
        doc.addImage(item.dataUrl, item.format, x, y, item.width, item.height);

        if (item.label) {
          doc.setFont("helvetica", "normal");
          doc.setFontSize(8);
          doc.setTextColor(...SLATE);
          const labelLines = doc.splitTextToSize(sanitizePdfText(item.label), cellWidth - 4).slice(0, 2);
          doc.text(labelLines, cellX + (cellWidth / 2), y + item.height + 4, { align: "center" });
        }
      });

      y += rowHeight + 4;
      row = [];
    };

    for (const image of images) {
      try {
        if (!image?.dataUrl) continue;
        const rendered = await renderImageWithAnnotations(image);
        const imageDisplayScale = getImageDisplayScale(image);
        const fitted = fitImage(
          rendered.width,
          rendered.height,
          cellWidth * imageDisplayScale,
          maxImageHeight * imageDisplayScale
        );
        imageCounter += 1;
        const userLabel = typeof image?.label === "string" ? image.label.trim() : "";
        // Purely numeric labels are legacy manual counters — ignore them and use
        // the auto-number instead. A non-numeric label is treated as the full
        // caption (e.g. "Figure 3 - Damaged flashing"), replacing the auto-label.
        const isLegacyNumeric = /^\d+$/.test(userLabel);
        const figureLabel = userLabel && !isLegacyNumeric ? userLabel : `Figure ${imageCounter}`;
        row.push({
          dataUrl: rendered.dataUrl,
          format: rendered.format,
          width: fitted.width,
          height: fitted.height,
          label: figureLabel,
        });
        if (row.length === imagesPerLine) flushRow();
      } catch {
        // Skip broken images.
      }
    }

    flushRow();
  };

  const estimateFirstImageRowHeight = (images: any[]) => {
    if (!images?.length) return 0;
    const imagesPerLine = Math.min(4, Math.max(1, Number(reportData.imagesPerLine) || 2));
    const gap = 4;
    const cellWidth = (CONTENT_W - gap * (imagesPerLine - 1)) / imagesPerLine;
    const maxImageHeight = imagesPerLine === 1 ? 110 : imagesPerLine === 2 ? 78 : imagesPerLine === 3 ? 62 : 48;
    const firstRow = images.slice(0, imagesPerLine);
    const heights = firstRow.map((image: any) => {
      const originalWidth = Number(image.originalWidth) || 400;
      const originalHeight = Number(image.originalHeight) || 300;
      const rotation = Number(image.rotation) || 0;
      const rotated = getRotatedDimensions(originalWidth, originalHeight, rotation);
      const imageDisplayScale = getImageDisplayScale(image);
      const fittedHeight = fitImage(
        rotated.width,
        rotated.height,
        cellWidth * imageDisplayScale,
        maxImageHeight * imageDisplayScale
      ).height;
      return fittedHeight + 8; // always reserve space for the "Figure X" caption
    });
    return Math.max(...heights, 0) + 4;
  };

  const estimateElementLeadHeight = (element: any) => {
    const headingHeight = estimateStatusHeadingHeight(stripStars(element.name || ""));
    const statusHeight = lineHeightForSize(8.5) + 2.5;
    const imageHeight = estimateFirstImageRowHeight(element.images);
    const textLeadHeight = lineHeightForSize(9.5) * 3 + 2;
    return headingHeight + statusHeight + Math.max(imageHeight, textLeadHeight) + 6;
  };

  const totalObs = reportData.rooms?.reduce((a: number, r: any) => a + (r.elements?.length || 0), 0) || 0;
  const majFails = reportData.rooms?.reduce((a: number, r: any) => a + (r.elements?.filter((e: any) => e.condition === "fail").length || 0), 0) || 0;
  const minFails = reportData.rooms?.reduce((a: number, r: any) => a + (r.elements?.filter((e: any) => e.condition === "maintenance").length || 0), 0) || 0;
  const passedCount = totalObs - majFails - minFails;
  const propertyScore = totalObs === 0
    ? 100
    : Math.round(((passedCount * 100) + (minFails * 70) + (majFails * 35)) / totalObs);
  const propertyScoreLabel =
    propertyScore >= 90 ? "Excellent condition"
    : propertyScore >= 80 ? "Good condition"
    : propertyScore >= 70 ? "Fair condition"
    : propertyScore >= 60 ? "Needs attention"
    : "Critical repairs advised";
  const propertyScoreColor: [number, number, number] =
    propertyScore >= 90 ? [22, 163, 74]
    : propertyScore >= 75 ? [217, 119, 6]
    : [220, 38, 38];
  const sectionHeadingFontSize = Math.min(30, Math.max(12, Number(reportData.sectionHeadingFontSize) || 16));

  if (coverTemplateAsset) {
    doc.addImage(coverTemplateAsset.dataUrl, coverTemplateAsset.format, 0, 0, PAGE_W, PAGE_H);
  } else {
    doc.setFillColor(255, 255, 255);
    doc.rect(0, 0, PAGE_W, PAGE_H, "F");
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(coverTitleFontSize);
  doc.setTextColor(15, 23, 42);
  doc.text(sanitizePdfText(coverPage.title || "Home Inspection Report"), coverTitleX, coverTitleY, { align: "center" });

  if (coverImageAsset) {
    doc.addImage(
      coverImageAsset.dataUrl,
      coverImageAsset.format,
      coverImageX,
      coverImageY,
      coverImageW,
      coverImageH
    );
  } else {
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(coverImageX, coverImageY, coverImageW, coverImageH, 6, 6, "S");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(148, 163, 184);
    doc.text("ADD MASTER IMAGE", coverImageX + coverImageW / 2, coverImageY + coverImageH / 2, { align: "center" });
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  const coverDetailBlocks = [
    { label: "Inspected on", valueLines: wrapWords(coverPage.inspectedOn || "-", 5) },
    { label: "Inspected by", valueLines: wrapWords(coverPage.inspectedBy || "-", 5) },
    { label: "Inspected at", valueLines: wrapWords(coverPage.address || "-", 5) },
  ];
  let coverDetailLineIndex = 0;
  coverDetailBlocks.forEach((block) => {
    const [firstLine = "-"] = block.valueLines.length > 0 ? block.valueLines : ["-"];
    drawCenteredCoverLine(block.label, firstLine, coverDetailsX, coverDetailsY + (coverDetailLineIndex * 6.4));
    coverDetailLineIndex += 1;

    doc.setFont("helvetica", "normal");
    block.valueLines.slice(1).forEach((line) => {
      doc.text(line, coverDetailsX, coverDetailsY + (coverDetailLineIndex * 6.4), { align: "center" });
      coverDetailLineIndex += 1;
    });

    coverDetailLineIndex += 0.45;
  });

  if (disclaimerPageAsset) {
    doc.addPage();
    doc.addImage(disclaimerPageAsset.dataUrl, disclaimerPageAsset.format, 0, 0, PAGE_W, PAGE_H);
  }

  doc.addPage();
  renderContentPageChrome(getPage());
  y = CONTENT_START_Y;
  addText("INSPECTION LEDGER", 16, { bold: true, color: [15, 23, 42], align: "center", gap: 1.5 });
  y += 6;

  const stats = [
    { label: "OBSERVATIONS", value: String(totalObs), color: [234, 88, 12] as [number, number, number] },
    { label: conditionLabels.maintenance.label.toUpperCase(), value: String(minFails), color: getConditionMeta("maintenance").color },
    { label: conditionLabels.fail.label.toUpperCase(), value: String(majFails), color: getConditionMeta("fail").color },
    { label: conditionLabels.pass.label.toUpperCase(), value: String(passedCount), color: getConditionMeta("pass").color },
  ];
  const cellW = CONTENT_W / 4;
  stats.forEach((stat, index) => {
    const x = MARGIN + index * cellW;
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(x, y, cellW - 2, 20, 1, 1, "F");
    doc.setDrawColor(...ORANGE);
    doc.setLineWidth(0.25);
    doc.roundedRect(x, y, cellW - 2, 20, 1, 1, "S");
    doc.setFontSize(6.5);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...stat.color);
    doc.text(stat.label, x + (cellW - 2) / 2, y + 5.5, { align: "center" });
    doc.setFontSize(18);
    doc.text(stat.value, x + (cellW - 2) / 2, y + 15, { align: "center" });
  });
  y += 26;

  doc.setFillColor(...ORANGE_LIGHT);
  doc.roundedRect(MARGIN, y, CONTENT_W, 24, 2, 2, "F");
  doc.setDrawColor(...ORANGE);
  doc.setLineWidth(0.4);
  doc.roundedRect(MARGIN, y, CONTENT_W, 24, 2, 2, "S");
  doc.setFontSize(7.5);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...ORANGE);
  doc.text("OVERALL PROPERTY SCORE", MARGIN + 5, y + 6);
  doc.setFontSize(24);
  doc.setTextColor(...propertyScoreColor);
  doc.text(`${propertyScore}/100`, MARGIN + 5, y + 17);
  doc.setFontSize(10);
  doc.setFont("helvetica", "bold");
  doc.text(propertyScoreLabel.toUpperCase(), PAGE_W - MARGIN - 5, y + 10, { align: "right" });
  doc.setFontSize(8.5);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(...SLATE);
  doc.text(
    `${passedCount} ${conditionLabels.pass.label.toLowerCase()}, ${minFails} ${conditionLabels.maintenance.label.toLowerCase()}, ${majFails} ${conditionLabels.fail.label.toLowerCase()}`,
    PAGE_W - MARGIN - 5,
    y + 16,
    { align: "right" }
  );
  y += 34;

  const tocPage = getPage();
  const tocStartY = y;
  const totalElements = reportData.rooms?.reduce((a: number, r: any) => a + (r.elements?.length || 0), 0) || 0;
  const tocSectionCount = (reportData.rooms?.length || 0) + 1;
  const tocEstimatedH = 14 + tocSectionCount * 9 + totalElements * 5 + 18;
  const tocFirstPageCapacity = Math.max(1, CONTENT_END_Y - tocStartY - 4);
  const tocOtherPageCapacity = Math.max(1, CONTENT_END_Y - CONTENT_START_Y - 4);
  const extraTocPages = tocEstimatedH > tocFirstPageCapacity
    ? Math.ceil((tocEstimatedH - tocFirstPageCapacity) / tocOtherPageCapacity)
    : 0;
  const tocPages = [tocPage];
  for (let index = 0; index < extraTocPages; index++) {
    doc.addPage();
    renderContentPageChrome(getPage());
    tocPages.push(getPage());
  }

  doc.addPage();
  renderContentPageChrome(getPage());
  y = CONTENT_START_Y;
  const sectionPages: { title: string; page: number; elements?: any[] }[] = [];
  sectionPages.push({ title: "0.0 Executive Summary", page: getPage() });
  currentSectionHeader = "0.0 EXECUTIVE SUMMARY";
  currentElementHeader = null;

  addSectionHeading("0.0 EXECUTIVE SUMMARY");
  addRichTextValue(
    reportData.executiveSummaryHtml || reportData.executiveSummary,
    reportData.executiveSummary || "No executive summary recorded.",
    { defaultSize: 14, defaultColor: BLACK, defaultAlign: "justify", indent: 2, gap: 2 }
  );

  for (let roomIndex = 0; roomIndex < (reportData.rooms || []).length; roomIndex++) {
    const room = reportData.rooms[roomIndex];
    doc.addPage();
    renderContentPageChrome(getPage());
    y = CONTENT_START_Y;
    currentSectionHeader = `${roomIndex + 1}.0 ${stripStars(room.name || "").toUpperCase()}`;
    currentElementHeader = null;
    sectionPages.push({
      title: `${roomIndex + 1}.0 ${stripStars(room.name || "")}`,
      page: getPage(),
      elements: room.elements,
    });

    addSectionHeading(currentSectionHeader);

    for (const element of room.elements || []) {
      ensureSpace(estimateElementLeadHeight(element));
      const conditionMeta = getConditionMeta(element.condition);
      currentElementHeader = {
        name: stripStars(element.name || ""),
        condition: element.condition,
      };
      addStatusHeading(stripStars(element.name || ""), element.condition);
      addText(conditionMeta.label, 8.5, { indent: 9, color: conditionMeta.color, italic: true, gap: 1.5 });

      if (element.images?.length) {
        await drawImageGrid(element.images);
        y += 4;
      }

      addRichTextValue(
        element.notesHtml || element.notes,
        element.notes || "No observations recorded.",
        { defaultSize: 14, defaultColor: BLACK, defaultAlign: "justify", indent: 4, gap: 2 }
      );
      y += 2;
      currentElementHeader = null;
    }
  }

  let closingPageNumber: number | null = null;
  if (closingPageAsset) {
    doc.addPage();
    closingPageNumber = getPage();
    doc.addImage(closingPageAsset.dataUrl, closingPageAsset.format, 0, 0, PAGE_W, PAGE_H);
  }

  let tocPageIndex = 0;
  const startTocPage = (pageIndex: number) => {
    doc.setPage(tocPages[pageIndex]);
    y = pageIndex === 0 ? tocStartY : CONTENT_START_Y;
    doc.setFontSize(9);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(20, 20, 20);
    doc.text(pageIndex === 0 ? "TABLE OF CONTENTS" : "TABLE OF CONTENTS (CONT.)", PAGE_W / 2, y, { align: "center" });
    y += 8;
  };

  const advanceTocPage = () => {
    if (tocPageIndex >= tocPages.length - 1) return false;
    tocPageIndex += 1;
    startTocPage(tocPageIndex);
    return true;
  };

  const ensureTocSpace = (need: number) => {
    if (y + need <= CONTENT_END_Y) return true;
    return advanceTocPage();
  };

  startTocPage(0);

  for (const section of sectionPages) {
    if (!ensureTocSpace(8)) break;
    const isRoom = section.title !== "0.0 Executive Summary";
    doc.setFontSize(10);
    doc.setFont("helvetica", isRoom ? "bold" : "normal");
    doc.setTextColor(30, 30, 30);
    const titleWidth = doc.getTextWidth(section.title);
    const pageLabel = String(section.page);
    doc.text(section.title, MARGIN, y);
    doc.setTextColor(160, 160, 160);
    doc.text(pageLabel, PAGE_W - MARGIN, y, { align: "right" });
    doc.setDrawColor(...ORANGE);
    doc.setLineWidth(0.2);
    doc.setLineDashPattern([0.5, 1.5], 0);
    doc.line(MARGIN + titleWidth + 2, y - 1.5, PAGE_W - MARGIN - doc.getTextWidth(pageLabel) - 2, y - 1.5);
    doc.setLineDashPattern([], 0);
    y += 6.5;

    for (const element of section.elements || []) {
      if (!ensureTocSpace(4.5)) break;
      const conditionMeta = getConditionMeta(element.condition);
      const elementName = stripStars(element.name || "");
      const truncated = elementName.length > 55 ? `${elementName.slice(0, 52)}...` : elementName;
      drawStatusIcon(MARGIN + 5, y - 0.65, element.condition, "sm");
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(...conditionMeta.color);
      doc.text(truncated, MARGIN + 10.8, y);
      y += 4.5;
    }

    if (!ensureTocSpace(1.5)) break;
    y += 1.5;
  }

  const totalPages = (doc as any).internal.getNumberOfPages();
  for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
    doc.setPage(pageNumber);
    if (pageNumber === 1 || pageNumber === closingPageNumber) continue;
    if (contentPageNumbers.has(pageNumber)) renderContentPageFrame(pageNumber);
    doc.setFontSize(7);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(150, 150, 150);
    doc.text("ProofIT AI (c) 2026", MARGIN, FOOTER_TEXT_Y);
    doc.text(`Page ${pageNumber} of ${totalPages}`, PAGE_W - MARGIN, FOOTER_TEXT_Y, { align: "right" });
  }

  const blob = doc.output("blob");
  if (options?.download !== false) {
    saveAs(blob, options?.fileName || `Inspection_Report_${reportData.reportId || "Draft"}.pdf`);
  }
  onComplete?.();
  return blob;
}

export const parseBulletParagraphs = (value: string | undefined) => {
  const plainText = richTextToPlainText(value);
  if (!plainText) return ["No observations recorded."];

  const cleaned = plainText.replace(/\*/g, "").trim();
  let points = cleaned.split("\n").map((point) => point.trim()).filter(Boolean);
  if (points.length === 1) {
    points = cleaned.split(/(?<=\.)\s+/).map((point) => point.trim()).filter(Boolean);
  }

  return points.map((point) => point.replace(/^[-*\u2022]\s*/, ""));
};
