import { REPORT_DISCLAIMER_PAGE_IMAGE_SRC } from "@/lib/report-assets";
import { cn } from "@/lib/utils";

interface ReportDisclaimerPageProps {
  className?: string;
}

export function ReportDisclaimerPage({ className }: ReportDisclaimerPageProps) {
  return (
    <section className={cn("relative overflow-hidden bg-white aspect-[1242/1755]", className)}>
      <img
        src={REPORT_DISCLAIMER_PAGE_IMAGE_SRC}
        alt="Proofit disclaimer page"
        className="absolute inset-0 h-full w-full object-contain"
      />
    </section>
  );
}
