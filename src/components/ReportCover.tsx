import { cn } from "@/lib/utils";
import type { ReportBrandingAssets, ReportCoverPage } from "@/lib/report-storage";

interface ReportCoverProps {
  coverPage: ReportCoverPage;
  branding?: ReportBrandingAssets;
  className?: string;
}

export function ReportCover({ coverPage, branding, className }: ReportCoverProps) {
  void branding;
  const chunkWords = (value: string, wordsPerLine: number) =>
    value
      .split(/\s+/)
      .filter(Boolean)
      .reduce<string[]>((lines, word, index) => {
        const lineIndex = Math.floor(index / wordsPerLine);
        lines[lineIndex] = lines[lineIndex] ? `${lines[lineIndex]} ${word}` : word;
        return lines;
      }, []);

  const titleX = coverPage.titleXPercent ?? 50;
  const titleY = coverPage.titleYPercent ?? 18;
  const titleFontSize = coverPage.titleFontSize ?? 24;
  const imageWidth = coverPage.imageWidthPercent ?? 46;
  const imageHeight = coverPage.imageHeightPercent ?? 28;
  const imageLeft = Math.min(90 - imageWidth, coverPage.imageXPercent ?? 27);
  const imageTop = coverPage.imageYPercent ?? 21;
  const detailsX = coverPage.detailsXPercent ?? 50;
  const detailsTop = coverPage.detailsYPercent ?? 84;
  const inspectedOnLines = chunkWords(coverPage.inspectedOn || "-", 5);
  const inspectedByLines = chunkWords(coverPage.inspectedBy || "-", 5);
  const inspectedAtLines = chunkWords(coverPage.address || "-", 5);
  const coverDetailBlocks = [
    {
      label: "Inspected on",
      valueLines: inspectedOnLines.length > 0 ? inspectedOnLines : ["-"],
    },
    {
      label: "Inspected by",
      valueLines: inspectedByLines.length > 0 ? inspectedByLines : ["-"],
    },
    {
      label: "Inspected at",
      valueLines: inspectedAtLines.length > 0 ? inspectedAtLines : ["-"],
    },
  ];

  return (
    <section className={cn("relative overflow-hidden bg-white aspect-[542/771]", className)}>
      <img
        src="/cover-template.png"
        alt="Report cover template"
        className="absolute inset-0 h-full w-full object-cover"
      />

      <div
        className="absolute z-10 w-[82%] -translate-x-1/2 text-center"
        style={{ left: `${titleX}%`, top: `${titleY}%` }}
      >
        <h1
          className="font-extrabold tracking-tight text-slate-950"
          style={{ fontSize: `${titleFontSize}px`, lineHeight: 1.08 }}
        >
          {coverPage.title || "Home Inspection Report"}
        </h1>
      </div>

      <div
        className="absolute z-10 overflow-hidden shadow-[0_18px_45px_rgba(15,23,42,0.18)]"
        style={{
          left: `${imageLeft}%`,
          top: `${imageTop}%`,
          width: `${imageWidth}%`,
          height: `${imageHeight}%`,
        }}
      >
        {coverPage.masterImageDataUrl ? (
          <img
            src={coverPage.masterImageDataUrl}
            alt="Cover property"
            className="h-full w-full object-fill"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-center text-sm font-medium text-slate-400">
            Upload the master image in the editor
          </div>
        )}
      </div>

      <div
        className="absolute z-10 w-[78%] -translate-x-1/2 text-center"
        style={{ left: `${detailsX}%`, top: `${detailsTop}%` }}
      >
        <div className="space-y-3 text-[1.08rem] leading-[1.7] text-slate-900">
          {coverDetailBlocks.map((block) => (
            <p key={block.label} className="whitespace-pre-line">
              <span className="font-bold">{block.label}</span>
              <span className="font-normal"> - {block.valueLines[0]}</span>
              {block.valueLines.slice(1).map((line) => (
                <span key={`${block.label}-${line}`} className="block font-normal">
                  {line}
                </span>
              ))}
            </p>
          ))}
        </div>
      </div>
    </section>
  );
}
