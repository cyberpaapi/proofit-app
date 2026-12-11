import { useRef, useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { ReportClosingPage } from "@/components/ReportClosingPage";
import { ReportCover } from "@/components/ReportCover";
import { ReportDisclaimerPage } from "@/components/ReportDisclaimerPage";
import {
  loadCurrentReport,
  loadReportBranding,
  markReportAsDownloaded,
  normalizeConditionLabels,
  normalizeCoverPage,
} from "@/lib/report-storage";
import { prepareReportForEditing } from "@/lib/report-sync";
import { REPORT_CLOSING_PAGE_IMAGE_SRC } from "@/lib/report-assets";
import { REPORT_DISCLAIMER_PAGE_IMAGE_SRC } from "@/lib/report-assets";
import { renderOptimizedReportImage } from "@/lib/export-image";
import { normalizeRichTextValue } from "@/lib/rich-text";
import { generateStructuredPdf, parseBulletParagraphs } from "@/lib/review-docpdf";
import {
  Settings,
  PenTool,
  History,
  StickyNote,
  Trash2,
  FileText,
  FileType,
  FileDown,
  Share2,
  Loader2,
} from "lucide-react";

const stripStars = (text: string | undefined) => {
  if (!text) return "";
  return text.replace(/\*/g, '');
};

const renderBulletPoints = (text: string | undefined) => {
  if (!text) return null;
  const cleanText = stripStars(text).trim();
  if (!cleanText) return null;

  let points = cleanText.split('\n').map(p => p.trim()).filter(p => p.length > 0);
  if (points.length === 1) {
    points = cleanText.split(/(?<=\.)\s+/).map(p => p.trim()).filter(p => p.length > 0);
  }
  points = points.map(p => p.replace(/^[-*\u2022]\s*/, ''));

  return (
    <ul className="list-disc pl-5 space-y-1 mt-2">
      {points.map((point, idx) => (
        <li key={idx} className="text-slate-700 leading-relaxed">{point}</li>
      ))}
    </ul>
  );
};

const renderFormattedText = (value: string | undefined, fallback?: string) => {
  const normalized = normalizeRichTextValue(value, fallback);
  if (!normalized.html) return null;

  return (
    <div
      className="text-[14px] text-black [text-align:justify] leading-relaxed [&_p]:mb-3 [&_p:last-child]:mb-0 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_li]:leading-relaxed [&_table]:my-4 [&_table]:w-full [&_table]:border-collapse [&_table+*]:mt-5 [&_th]:border [&_th]:border-slate-300 [&_th]:bg-slate-100 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_td]:border [&_td]:border-slate-300 [&_td]:px-3 [&_td]:py-2 [&_td]:align-top"
      dangerouslySetInnerHTML={{ __html: normalized.html }}
    />
  );
};

const removeStarsRecursively = (obj: any): any => {
  if (typeof obj === 'string') {
    return obj.replace(/\*/g, '');
  } else if (Array.isArray(obj)) {
    return obj.map(removeStarsRecursively);
  } else if (typeof obj === 'object' && obj !== null) {
    const newObj: any = {};
    for (const key in obj) {
      newObj[key] = removeStarsRecursively(obj[key]);
    }
    return newObj;
  }
  return obj;
};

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

export function Review() {
  const reportRef = useRef<HTMLDivElement>(null);
  const [reportData, setReportData] = useState<any>(null);
  const [selectedFormat, setSelectedFormat] = useState<'pdf' | 'docpdf' | 'word'>('pdf');
  const [isExporting, setIsExporting] = useState(false);
  const [branding] = useState(() => loadReportBranding());

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      let report = await loadCurrentReport();
      if (report?.reportId) {
        try {
          // Export the latest saved version, not an out-of-date copy left on this computer.
          const prepared = await prepareReportForEditing(report.reportId);
          if (prepared.report) report = prepared.report;
        } catch (error) {
          console.error("Unable to check the cloud for the latest version", error);
        }
      }
      if (report && !cancelled) {
        setReportData(removeStarsRecursively(report));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const getLatestReportData = async () => {
    const latest = await loadCurrentReport();
    return latest ? removeStarsRecursively(latest) : reportData;
  };

  useEffect(() => {
    const handleDraftSaved = () => {
      void (async () => {
        const latest = await getLatestReportData();
        if (latest) {
          setReportData(latest);
        }
      })();
    };

    window.addEventListener("proofit-draft-saved", handleDraftSaved);
    return () => {
      window.removeEventListener("proofit-draft-saved", handleDraftSaved);
    };
  }, [reportData]);

  const markExportComplete = (reportId?: string) => {
    markReportAsDownloaded(reportId);
  };

  const handleGeneratePDF = async () => {
    const latestReport = await getLatestReportData();
    if (!latestReport) return;
    setReportData(latestReport);
    setIsExporting(true);
    try {
      await generateStructuredPdf(latestReport, branding, () => markExportComplete(latestReport.reportId));
    } catch (error) {
      console.error('PDF export failed:', error);
      alert('PDF download failed to start. Please try again.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleShare = () => {
    if (navigator.share) {
      navigator.share({
        title: 'Inspection Report',
        text: 'Check out this inspection report',
        url: window.location.href,
      }).catch(console.error);
    } else {
      navigator.clipboard.writeText(window.location.href);
      alert("Link copied to clipboard!");
    }
  };

  // ── Doc PDF: programmatic jsPDF render from structured data (no html2pdf) ──
  const handleDocPDF = async () => {
    await handleGeneratePDF();
  };

  const handleGenerateWord = async () => {
    const latestReport = await getLatestReportData();
    if (!latestReport) return;
    setReportData(latestReport);
    setIsExporting(true);
    try {
      const {
        Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun,
      } = await import('docx');
      const { saveAs } = await import('file-saver');
      const wordConditionLabels = normalizeConditionLabels(latestReport.conditionLabels);
      const wordConditionColor = (condition: 'pass' | 'maintenance' | 'fail') =>
        condition === 'fail'
          ? (wordConditionLabels.fail.color === 'green' ? '16A34A' : wordConditionLabels.fail.color === 'yellow' ? 'D97706' : 'CC0000')
          : condition === 'maintenance'
            ? (wordConditionLabels.maintenance.color === 'green' ? '16A34A' : wordConditionLabels.maintenance.color === 'yellow' ? 'D97706' : 'CC0000')
            : (wordConditionLabels.pass.color === 'green' ? '16A34A' : wordConditionLabels.pass.color === 'yellow' ? 'D97706' : 'CC0000');

      const parseBullets = (text: string | undefined): string[] => {
        if (!text) return ['No observations recorded.'];
        const clean = text.replace(/\*/g, '').trim();
        let pts = clean.split('\n').map(p => p.trim()).filter(Boolean);
        if (pts.length === 1) pts = clean.split(/(?<=\.)\s+/).map(p => p.trim()).filter(Boolean);
        return pts.map(p => p.replace(/^[-*\u2022]\s*/, ''));
      };

      const conditionColor = (c: string) =>
        c === 'fail'
          ? wordConditionColor('fail')
          : c === 'maintenance'
            ? wordConditionColor('maintenance')
            : wordConditionColor('pass');

      const totalObs = latestReport.rooms?.reduce((a: number, r: any) => a + (r.elements?.length || 0), 0) || 0;
      const majFails = latestReport.rooms?.reduce((a: number, r: any) => a + (r.elements?.filter((e: any) => e.condition === 'fail').length || 0), 0) || 0;
      const minFails = latestReport.rooms?.reduce((a: number, r: any) => a + (r.elements?.filter((e: any) => e.condition === 'maintenance').length || 0), 0) || 0;
      const passed = totalObs - majFails - minFails;

      const sectionChildren: any[] = [];
      const loadDocImage = async (src: string) => {
        const response = await fetch(src);
        const blob = await response.blob();
        const data = await blob.arrayBuffer();
        const objectUrl = URL.createObjectURL(blob);

        const dimensions = await new Promise<{ width: number; height: number }>((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve({ width: image.naturalWidth || image.width, height: image.naturalHeight || image.height });
          image.onerror = () => reject(new Error(`Unable to load image: ${src}`));
          image.src = objectUrl;
        });

        URL.revokeObjectURL(objectUrl);
        const imageType: 'png' | 'jpg' =
          blob.type === 'image/png'
            ? 'png'
            : blob.type === 'image/jpeg'
              ? 'jpg'
              : src.toLowerCase().endsWith('.png')
                ? 'png'
                : 'jpg';

        return { data, type: imageType, ...dimensions };
      };

      // ── Cover ──
      sectionChildren.push(
        new Paragraph({ text: 'Inspection Ledger', heading: HeadingLevel.TITLE }),
        new Paragraph({ children: [new TextRun({ text: latestReport.propertyAddress || '', bold: true, size: 22 })] }),
        new Paragraph({ text: '' }),
      );

      // ── Stats summary ──
      sectionChildren.push(
        new Paragraph({
          children: [
            new TextRun({ text: `Observations: ${totalObs}   `, bold: true, color: 'EA580C', size: 22 }),
            new TextRun({ text: `${wordConditionLabels.maintenance.label}: ${minFails}   `, bold: true, color: wordConditionColor('maintenance'), size: 22 }),
            new TextRun({ text: `${wordConditionLabels.fail.label}: ${majFails}   `, bold: true, color: wordConditionColor('fail'), size: 22 }),
            new TextRun({ text: `${wordConditionLabels.pass.label}: ${passed}`, bold: true, color: wordConditionColor('pass'), size: 22 }),
          ],
          spacing: { after: 200 },
        }),
        new Paragraph({ text: '' }),
      );

      // ── Table of Contents ──
      sectionChildren.push(
        new Paragraph({ children: [new TextRun({ text: 'TABLE OF CONTENTS', bold: true, size: 20, allCaps: true })], spacing: { after: 120 } }),
        new Paragraph({
          children: [
            new TextRun({ text: '0.0 Executive Summary', size: 20 }),
            new TextRun({ text: '\t00', size: 20, color: '888888' }),
          ],
          tabStops: [{ type: 'right', position: 8640, leader: 'dot' }],
          spacing: { after: 80 },
        }),
        ...(latestReport.rooms || []).map((room: any, i: number) =>
          new Paragraph({
            children: [
              new TextRun({ text: `${i + 1}.0 ${stripStars(room.name || '')}`, bold: true, size: 20 }),
              new TextRun({ text: `\t${String(i + 1).padStart(2, '0')}`, size: 20, color: '888888' }),
            ],
            tabStops: [{ type: 'right', position: 8640, leader: 'dot' }],
            spacing: { after: 60 },
          })
        ),
        new Paragraph({ text: '' }),
      );

      // ── Executive Summary ──
      sectionChildren.push(
        new Paragraph({ text: '0.0 Executive Summary', heading: HeadingLevel.HEADING_1, pageBreakBefore: true }),
        new Paragraph({ text: '' }),
        ...parseBulletParagraphs(latestReport.executiveSummaryHtml || latestReport.executiveSummary).map(
          pt => new Paragraph({ text: pt, bullet: { level: 0 } })
        ),
      );

      // ── Rooms ──
      for (let i = 0; i < (latestReport.rooms || []).length; i++) {
        const room = latestReport.rooms[i];
        sectionChildren.push(
          new Paragraph({
            text: `${i + 1}.0 ${room.name || ''}`,
            heading: HeadingLevel.HEADING_1,
            pageBreakBefore: true,
          }),
          new Paragraph({ text: '' }),
        );

        for (const el of (room.elements || [])) {
          // Element heading with colour-coded condition
          sectionChildren.push(
            new Paragraph({
              children: [
                new TextRun({
                  text: `[${(
                    el.condition === 'fail'
                      ? wordConditionLabels.fail.label
                      : el.condition === 'maintenance'
                        ? wordConditionLabels.maintenance.label
                        : wordConditionLabels.pass.label
                  ).toUpperCase()}]  `,
                  bold: true,
                  color: conditionColor(el.condition),
                  size: 20,
                }),
                new TextRun({ text: el.name || '', bold: true, size: 22 }),
              ],
              spacing: { before: 240, after: 80 },
            }),
          );

          // Images (if any)
          for (const img of (el.images || [])) {
            try {
              const rendered = await renderOptimizedReportImage(img, {
                mimeType: 'image/jpeg',
                jpegQuality: 0.76,
                maxDimension: 1600,
                maxPixels: 1_800_000,
              });
              const maxW = 400;
              const targetWidth = Math.min(maxW, rendered.width);
              const ratio = rendered.height / rendered.width;
              sectionChildren.push(
                new Paragraph({
                  children: [
                    new ImageRun({
                      data: rendered.buffer,
                      transformation: { width: targetWidth, height: Math.round(targetWidth * ratio) },
                      type: 'jpg' as any,
                    }),
                  ],
                  spacing: { after: 100 },
                })
              );
              if (typeof img.label === 'string' && img.label.trim()) {
                sectionChildren.push(
                  new Paragraph({
                    children: [new TextRun({ text: img.label.trim(), italics: true, size: 18, color: '666666' })],
                    alignment: 'center' as any,
                    spacing: { after: 120 },
                  })
                );
              }
            } catch { /* skip image if fetch fails */ }
          }

          // Bullet notes
          sectionChildren.push(
            ...parseBulletParagraphs(el.notesHtml || el.notes).map(pt => new Paragraph({ text: pt, bullet: { level: 0 }, spacing: { after: 60 } })),
            new Paragraph({ text: '' }),
          );
        }
      }

      try {
        const closingPageImage = await loadDocImage(REPORT_CLOSING_PAGE_IMAGE_SRC);
        const maxWidth = 420;
        const maxHeight = 700;
        const scale = Math.min(maxWidth / closingPageImage.width, maxHeight / closingPageImage.height, 1);
        sectionChildren.push(
          new Paragraph({
            pageBreakBefore: true,
            children: [
              new ImageRun({
                data: closingPageImage.data,
                transformation: {
                  width: Math.round(closingPageImage.width * scale),
                  height: Math.round(closingPageImage.height * scale),
                },
                type: closingPageImage.type,
              }),
            ],
          })
        );
      } catch {
        // Skip closing page in Word if the asset cannot be loaded.
      }

      const doc = new Document({
        sections: [{ children: sectionChildren }],
        styles: {
          default: {
            document: { run: { font: 'Calibri', size: 22 } },
          },
        },
      });

      const blob = await Packer.toBlob(doc);
      saveAs(blob, `Inspection_Report_${latestReport.reportId || 'Draft'}.docx`);
      markExportComplete(latestReport.reportId);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExport = () => {
    if (selectedFormat === 'pdf') return handleGeneratePDF();
    if (selectedFormat === 'docpdf') return handleDocPDF();
    if (selectedFormat === 'word') return handleGenerateWord();
  };

  useEffect(() => {
    const handleGenerate = () => handleDocPDF();
    window.addEventListener('generate-pdf', handleGenerate);
    
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('download') === 'true' && reportData) {
      setTimeout(() => {
        handleDocPDF();
        window.history.replaceState({}, document.title, '/review');
      }, 1000);
    }

    return () => window.removeEventListener('generate-pdf', handleGenerate);
  }, [reportData]);

  const majorRepairs = reportData?.rooms?.reduce((acc: number, room: any) => 
    acc + (room.elements?.filter((el: any) => el.condition === 'fail').length || 0), 0) || 0;
  const minorRepairs = reportData?.rooms?.reduce((acc: number, room: any) => 
    acc + (room.elements?.filter((el: any) => el.condition === 'maintenance').length || 0), 0) || 0;
  const totalObservations = reportData?.rooms?.reduce((acc: number, room: any) => 
    acc + (room.elements?.length || 0), 0) || 0;
  const passedItems = totalObservations - majorRepairs - minorRepairs;
  const conditionLabels = normalizeConditionLabels(reportData?.conditionLabels);
  const sectionHeadingFontSize = reportData?.sectionHeadingFontSize ?? 16;

  const getConditionPresentation = (condition: string | undefined) => {
    const config =
      condition === 'fail'
        ? conditionLabels.fail
        : condition === 'maintenance'
          ? conditionLabels.maintenance
          : conditionLabels.pass;

    if (config.color === 'green') {
      return {
        label: config.label,
        text: 'text-emerald-600',
        strongText: 'text-emerald-700',
        soft: 'bg-emerald-100 text-emerald-600',
      };
    }

    if (config.color === 'yellow') {
      return {
        label: config.label,
        text: 'text-amber-600',
        strongText: 'text-amber-700',
        soft: 'bg-amber-100 text-amber-600',
      };
    }

    return {
      label: config.label,
      text: 'text-red-600',
      strongText: 'text-red-700',
      soft: 'bg-red-100 text-red-600',
    };
  };

  const scrollToSection = (id: string) => {
    const element = document.getElementById(id);
    if (element) {
      element.scrollIntoView({ behavior: 'smooth' });
    }
  };

  return (
    <div className="flex-1 flex overflow-hidden bg-slate-50/50 print:bg-white print:overflow-visible">
      {/* Left Sidebar (Persistent) */}
      <aside className="w-80 bg-white border-r border-slate-200 flex flex-col shadow-sm z-10 print:hidden overflow-y-auto">
        <div className="p-6 border-b border-slate-100">
          <h2 className="text-sm font-bold uppercase tracking-widest text-slate-500 mb-4">
            Document Index
          </h2>
          <div className="space-y-3">
            <div 
              className="flex justify-between items-center group cursor-pointer p-2 rounded-md hover:bg-slate-50 transition-colors"
              onClick={() => scrollToSection('executive-summary')}
            >
              <span className="text-slate-700 font-medium group-hover:text-orange-600 text-sm">
                Executive Summary
              </span>
            </div>
            {reportData?.rooms?.map((room: any, index: number) => (
              <div 
                key={index} 
                className="flex justify-between items-center group cursor-pointer p-2 rounded-md hover:bg-slate-50 transition-colors"
                onClick={() => scrollToSection(`room-${index}`)}
              >
                <span className="text-slate-600 font-medium group-hover:text-orange-600 text-sm truncate pr-4">
                  {room.name}
                </span>
                <span className="text-xs font-bold text-slate-400 bg-slate-100 px-2 py-1 rounded-full">
                  {room.elements?.length || 0}
                </span>
              </div>
            ))}
          </div>
        </div>
      </aside>

      {/* Main Content Area (Review Canvas) */}
      <main className="flex-1 overflow-y-auto p-8 flex flex-col items-center relative print:p-0 print:overflow-visible">
        {/* Quick Stats Bar */}
        <div className="w-full max-w-5xl mb-8 grid grid-cols-1 md:grid-cols-4 gap-4 print:hidden">
          <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-100 flex flex-col">
            <span className="text-slate-500 text-[10px] font-bold uppercase tracking-widest mb-1">
              Observations
            </span>
            <span className="text-3xl font-extrabold text-orange-600">
              {totalObservations}
            </span>
          </div>
          <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-100 flex flex-col">
            <span className={`text-[10px] font-bold uppercase tracking-widest mb-1 ${getConditionPresentation('maintenance').text}`}>
              {conditionLabels.maintenance.label}
            </span>
            <span className={`text-3xl font-extrabold ${getConditionPresentation('maintenance').text}`}>
              {minorRepairs}
            </span>
          </div>
          <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-100 flex flex-col">
            <span className={`text-[10px] font-bold uppercase tracking-widest mb-1 ${getConditionPresentation('fail').text}`}>
              {conditionLabels.fail.label}
            </span>
            <span className={`text-3xl font-extrabold ${getConditionPresentation('fail').text}`}>
              {majorRepairs}
            </span>
          </div>
          <div className="bg-white p-5 rounded-xl shadow-sm border border-slate-100 flex flex-col">
            <span className={`text-[10px] font-bold uppercase tracking-widest mb-1 ${getConditionPresentation('pass').text}`}>
              {conditionLabels.pass.label}
            </span>
            <span className={`text-3xl font-extrabold ${getConditionPresentation('pass').text}`}>
              {passedItems}
            </span>
          </div>
        </div>

        {/* The Paper Ledger (Report Preview) */}
        <div 
          ref={reportRef}
          className="w-full max-w-4xl bg-white min-h-[1200px] shadow-xl p-16 flex flex-col relative mb-32 border border-slate-200 print:shadow-none print:border-none print:p-0 print:m-0 print:w-full print:max-w-none"
        >
          {reportData?.coverPage && (
            <>
              <ReportCover
                coverPage={normalizeCoverPage(reportData.coverPage, {
                  inspectedOn: reportData?.inspectionDate,
                  inspectedBy: reportData?.info?.inspector,
                  address: reportData?.propertyAddress,
                })}
                branding={branding}
                className="min-h-[1100px] -mx-16 -mt-16 mb-0 print:m-0"
              />
              <div className="html2pdf__page-break"></div>
              <ReportDisclaimerPage className="min-h-[1100px] -mx-16 my-0 print:m-0" />
              <div className="html2pdf__page-break"></div>
            </>
          )}

          {/* Report Header */}
          <div className="border-b-[3px] border-orange-500 pb-7 mb-12">
            <div className="flex items-start justify-between gap-4 mb-6">
              <div className="max-w-md">
                <p className="text-sm leading-relaxed text-slate-600">
                  {stripStars(reportData?.propertyAddress) || "742 Evergreen Terrace, Springfield, OR 97403"}
                </p>
              </div>
            </div>
            <h1 className="text-5xl font-extrabold text-zinc-900 tracking-[0.14em] uppercase text-center">
              Inspection Ledger
            </h1>
          </div>

          {/* Color-Coded Summary (Above TOC) */}
          <section className="mb-12">
            <div className="grid grid-cols-4 gap-4">
              <div className="bg-slate-50 p-4 rounded-lg border border-slate-100 flex flex-col items-center justify-center text-center">
                <span className="text-orange-600 text-[10px] font-bold uppercase tracking-widest mb-1">Observations</span>
                <span className="text-2xl font-extrabold text-orange-600">{totalObservations}</span>
              </div>
              <div className="bg-slate-50 p-4 rounded-lg border border-slate-100 flex flex-col items-center justify-center text-center">
                <span className={`text-[10px] font-bold uppercase tracking-widest mb-1 ${getConditionPresentation('maintenance').text}`}>{conditionLabels.maintenance.label}</span>
                <span className={`text-2xl font-extrabold ${getConditionPresentation('maintenance').text}`}>{minorRepairs}</span>
              </div>
              <div className="bg-slate-50 p-4 rounded-lg border border-slate-100 flex flex-col items-center justify-center text-center">
                <span className={`text-[10px] font-bold uppercase tracking-widest mb-1 ${getConditionPresentation('fail').text}`}>{conditionLabels.fail.label}</span>
                <span className={`text-2xl font-extrabold ${getConditionPresentation('fail').text}`}>{majorRepairs}</span>
              </div>
              <div className="bg-slate-50 p-4 rounded-lg border border-slate-100 flex flex-col items-center justify-center text-center">
                <span className={`text-[10px] font-bold uppercase tracking-widest mb-1 ${getConditionPresentation('pass').text}`}>{conditionLabels.pass.label}</span>
                <span className={`text-2xl font-extrabold ${getConditionPresentation('pass').text}`}>{passedItems}</span>
              </div>
            </div>
          </section>

          {/* Table of Contents */}
          <div className="border-t border-orange-200 mb-10"></div>
          <section className="mb-16">
            <h2
              className="font-bold uppercase tracking-[0.2em] text-zinc-900 mb-8 text-center"
              style={{ fontSize: `${sectionHeadingFontSize}px` }}
            >
              Table of Contents
            </h2>
            <div className="space-y-6">
              <div
                className="flex justify-between items-end group cursor-pointer pb-1"
                onClick={() => scrollToSection('executive-summary')}
              >
                <span className="text-slate-900 font-medium border-b border-dotted border-orange-200 flex-1 pb-1 group-hover:text-orange-600 transition-colors">
                  Executive Summary
                </span>
                <span className="text-slate-400 ml-4 font-mono text-sm">00</span>
              </div>
              {reportData?.rooms?.map((room: any, index: number) => (
                <div key={index} className="block">
                  <div
                    className="flex justify-between items-end group cursor-pointer mb-3 avoid-break print:break-inside-avoid"
                    onClick={() => scrollToSection(`room-${index}`)}
                  >
                    <span className="text-slate-900 font-semibold border-b border-dotted border-orange-200 flex-1 pb-1 group-hover:text-orange-600 transition-colors">
                      {stripStars(room.name)}
                    </span>
                    <span className="text-slate-400 ml-4 font-mono text-sm">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </div>
                  {/* Subsections (Elements) */}
                  {room.elements && room.elements.length > 0 && (
                    <div className="pl-5 space-y-2.5 mt-2">
                      {room.elements.map((el: any, elIndex: number) => (
                        <div key={elIndex} className="avoid-break print:break-inside-avoid">
                          <span className={`text-sm leading-snug break-words ${getConditionPresentation(el.condition).strongText}`}>
                            {stripStars(el.name)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* Executive Summary */}
          <div className="html2pdf__page-break"></div>
          <section id="executive-summary" className="mb-16 pt-4 block">
            <h2
              className="font-bold uppercase tracking-[0.2em] text-zinc-900 mb-8 leading-loose overflow-visible text-center"
              style={{ fontSize: `${sectionHeadingFontSize}px` }}
            >
              Executive Summary
            </h2>
            <div className="p-8 bg-slate-50 rounded-lg print:bg-transparent print:p-0 print:border-none">
              <div className="text-slate-700 leading-loose mb-8 italic print:text-black">
                {renderFormattedText(
                  reportData?.executiveSummaryHtml || reportData?.executiveSummary,
                  "The subject property is a single-family residential structure built circa 1985. Overall, the structure is sound, however, several critical life-safety issues were identified during the walkthrough. These require immediate professional remediation."
                )}
              </div>
            </div>
          </section>

          {/* Room Detail (Preview) */}
          {reportData?.rooms?.map((room: any, index: number) => {
            const renderObservation = (element: any, elIndex: number) => {
              const hasImages = element.images && element.images.length > 0;
              const conditionPresentation = getConditionPresentation(element.condition);
              const conditionIcon = element.condition === 'fail'
                ? (
                  <div className={`w-5 h-5 rounded-full flex items-center justify-center mr-3 mt-0.5 shrink-0 ${conditionPresentation.soft}`}>
                    <span className="text-[11px] font-bold leading-none">!</span>
                  </div>
                )
                : element.condition === 'maintenance'
                ? (
                  <div className={`w-5 h-5 rounded-full flex items-center justify-center mr-3 mt-0.5 shrink-0 ${conditionPresentation.soft}`}>
                    <span className="text-sm font-bold leading-none -mt-px">-</span>
                  </div>
                )
                : (
                  <div className={`w-5 h-5 rounded-full flex items-center justify-center mr-3 mt-0.5 shrink-0 ${conditionPresentation.soft}`}>
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                    </svg>
                  </div>
                );

              return (
                <li key={elIndex} className="block mb-8">
                  {/* IMAGES: each image individually gets avoid-break, NOT the grid wrapper */}
                  {hasImages && (
                    <div
                      className="grid gap-4 mb-6"
                      style={{ gridTemplateColumns: `repeat(${reportData?.imagesPerLine || 2}, minmax(0, 1fr))` }}
                    >
                      {element.images.map((img: any) => (
                        <div key={img.id} className="avoid-break print:break-inside-avoid flex justify-center">
                          <div
                            className="relative border border-slate-200 p-1 bg-slate-50 print:border-none print:bg-transparent print:p-0"
                            style={{ width: `${Math.round(getImageDisplayScale(img) * 100)}%` }}
                          >
                          <div className="relative w-full h-full overflow-hidden">
                            <img
                              src={img.dataUrl}
                              alt="Observation"
                              className="w-full h-auto block object-contain"
                              style={{ transform: `rotate(${img.rotation || 0}deg)` }}
                            />
                            {img.annotations && img.annotations.length > 0 && (
                              <svg
                                viewBox={`0 0 ${img.originalWidth || 800} ${img.originalHeight || 600}`}
                                className="absolute inset-0 w-full h-full pointer-events-none"
                                style={{ transform: `rotate(${img.rotation}deg)` }}
                              >
                                <defs>
                                  <marker id={`arrowhead-review-${img.id}`} markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                                    <polygon points="0 0, 10 3.5, 0 7" fill="#ef4444" />
                                  </marker>
                                </defs>
                                {img.annotations.map((ann: any) => {
                                  if (ann.type === 'arrow') {
                                    return (
                                      <g key={ann.id} transform={`translate(${ann.x}, ${ann.y}) rotate(${ann.rotation}) scale(${ann.scaleX}, ${ann.scaleY})`}>
                                        <line x1="0" y1="0" x2="100" y2="100" stroke={ann.color} strokeWidth="6" markerEnd={`url(#arrowhead-review-${img.id})`} />
                                      </g>
                                    );
                                  }
                                  if (ann.type === 'text') {
                                    return (
                                      <g key={ann.id} transform={`translate(${ann.x}, ${ann.y}) rotate(${ann.rotation}) scale(${ann.scaleX}, ${ann.scaleY})`}>
                                        <text fill={ann.color} fontSize={ann.fontSize || 24} fontFamily="sans-serif" dominantBaseline="hanging">
                                          {ann.text}
                                        </text>
                                      </g>
                                    );
                                  }
                                  if (ann.type === 'circle') {
                                    return (
                                      <g key={ann.id} transform={`translate(${ann.x}, ${ann.y}) rotate(${ann.rotation}) scale(${ann.scaleX}, ${ann.scaleY})`}>
                                        <circle cx="0" cy="0" r={ann.radius || 45} fill="none" stroke={ann.color} strokeWidth="6" />
                                      </g>
                                    );
                                  }
                                  return null;
                                })}
                              </svg>
                            )}
                          </div>
                          {img.label?.trim() && (
                            <p className="px-2 py-2 text-center text-xs font-medium text-slate-600 print:text-black">
                              {img.label}
                            </p>
                          )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* TEXT BLOCK: name + notes in one avoid-break block */}
                  <div className="flex items-start w-full avoid-break print:break-inside-avoid">
                    {conditionIcon}
                    <div className="text-sm text-slate-600 flex-1">
                      <strong className="inline-block mb-1 text-slate-900">{stripStars(element.name)}:</strong>
                      <p className={`text-[11px] font-bold uppercase tracking-wider mb-2 ${conditionPresentation.text}`}>
                        {conditionPresentation.label}
                      </p>
                      {renderFormattedText(element.notesHtml || element.notes, "No observations recorded.")}
                    </div>
                  </div>
                </li>
              );
            };

            return (
              <div key={index}>
                <div className="html2pdf__page-break"></div>
                <section id={`room-${index}`} className="mb-16 pt-4">
                  <h2
                    className="font-bold uppercase tracking-[0.2em] text-zinc-900 mb-8 leading-loose overflow-visible text-center"
                    style={{ fontSize: `${sectionHeadingFontSize}px` }}
                  >
                    {index + 1}.0 {stripStars(room.name)}
                  </h2>
                  <div>
                    {room.elements && room.elements.length > 0 && (
                      <ul className="space-y-6">
                        {room.elements.map((element: any, elIndex: number) =>
                          renderObservation(element, elIndex)
                        )}
                      </ul>
                    )}
                  </div>
                </section>
              </div>
            );
          })}

          {/* Page Footer */}
          <div className="mt-10 pt-4 border-t-[3px] border-orange-500 flex items-center justify-between gap-3 text-[10px] text-slate-400 font-bold">
            <span className="uppercase tracking-[0.2em]">ProofIT AI (c) 2026</span>
            <span className="uppercase tracking-[0.2em]">Ready for export</span>
          </div>
          <div className="html2pdf__page-break"></div>
          <ReportClosingPage className="min-h-[1100px] -mx-16 -mb-16 mt-0 print:m-0" />
        </div>

        {/* Bottom Action Hub (Floating) */}
        <div className="fixed bottom-10 left-1/2 -translate-x-1/2 flex items-center gap-3 bg-slate-900/95 backdrop-blur-md text-white p-3 rounded-2xl shadow-2xl z-50 print:hidden">
          {/* Format Pills */}
          <div className="flex items-center gap-1 bg-white/10 rounded-xl p-1">
            <button
              onClick={() => setSelectedFormat('docpdf')}
              className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold transition-all ${selectedFormat === 'docpdf' ? 'bg-white text-slate-900' : 'text-white/70 hover:text-white'}`}
            >
              <FileDown className="w-4 h-4" />
              PDF
            </button>
            <button
              onClick={() => setSelectedFormat('pdf')}
              className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold transition-all ${selectedFormat === 'pdf' ? 'bg-white text-slate-900' : 'text-white/70 hover:text-white'}`}
            >
              <FileText className="w-4 h-4" />
              PDF (Legacy)
            </button>
            <button
              onClick={() => setSelectedFormat('word')}
              className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-bold transition-all ${selectedFormat === 'word' ? 'bg-white text-slate-900' : 'text-white/70 hover:text-white'}`}
            >
              <FileType className="w-4 h-4" />
              Word (.docx)
            </button>
          </div>

          {/* Download Button */}
          <Button
            className="flex items-center gap-2 px-6 py-6 rounded-xl font-bold text-base transition-all active:scale-95 shrink-0"
            onClick={handleExport}
            disabled={isExporting}
          >
            {isExporting ? <Loader2 className="w-5 h-5 animate-spin" /> : <FileDown className="w-5 h-5" />}
            {isExporting ? 'Exporting…' : 'Download'}
          </Button>

          {/* Share */}
          <Button
            variant="secondary"
            className="flex items-center gap-2 px-5 py-6 rounded-xl font-bold text-base transition-all active:scale-95 shrink-0"
            onClick={handleShare}
          >
            <Share2 className="w-5 h-5" />
            Share
          </Button>
        </div>
      </main>

      {/* Utility Action Sidebar */}
      <aside className="hidden xl:flex w-16 bg-white border-l border-slate-200 flex-col items-center py-6 gap-8 shrink-0 print:hidden">
        <button
          className="p-2 text-slate-400 hover:text-orange-600 transition-colors"
          title="Print Settings"
        >
          <Settings className="w-5 h-5" />
        </button>
        <button
          className="p-2 text-slate-400 hover:text-orange-600 transition-colors"
          title="Digital Signature"
        >
          <PenTool className="w-5 h-5" />
        </button>
        <button
          className="p-2 text-slate-400 hover:text-orange-600 transition-colors"
          title="Version History"
        >
          <History className="w-5 h-5" />
        </button>
        <button
          className="p-2 text-slate-400 hover:text-orange-600 transition-colors"
          title="Add Annotations"
        >
          <StickyNote className="w-5 h-5" />
        </button>
        <div className="h-px w-8 bg-slate-100 mt-auto"></div>
        <button
          className="p-2 text-slate-400 hover:text-red-600 transition-colors"
          title="Discard Changes"
        >
          <Trash2 className="w-5 h-5" />
        </button>
      </aside>
    </div>
  );
}
