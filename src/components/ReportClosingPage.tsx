import { cn } from "@/lib/utils";
import { REPORT_CLOSING_PAGE_IMAGE_SRC } from "@/lib/report-assets";

interface ReportClosingPageProps {
  className?: string;
}

export function ReportClosingPage({ className }: ReportClosingPageProps) {
  return (
    <section className={cn("relative overflow-hidden bg-white aspect-[541/959]", className)}>
      <img
        src={REPORT_CLOSING_PAGE_IMAGE_SRC}
        alt="Proofit closing page"
        className="absolute inset-0 h-full w-full object-cover"
      />
    </section>
  );
}
