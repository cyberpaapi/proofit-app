import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { normalizeRichTextValue } from "@/lib/rich-text";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, List, Underline } from "lucide-react";

interface RichTextEditorProps {
  value?: string;
  onChange: (html: string, plainText: string) => void;
  placeholder?: string;
  className?: string;
}

const FONT_SIZE_OPTIONS = [
  { label: "14", value: "3" },
  { label: "16", value: "4" },
  { label: "18", value: "5" },
  { label: "24", value: "6" },
  { label: "32", value: "7" },
];

const TEXT_COLOR_OPTIONS = [
  "#000000",
  "#0f172a",
  "#334155",
  "#64748b",
  "#dc2626",
  "#ea580c",
  "#ca8a04",
  "#16a34a",
  "#2563eb",
  "#7c3aed",
  "#db2777",
];

export function RichTextEditor({
  value,
  onChange,
  placeholder = "Start typing...",
  className = "",
}: RichTextEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const selectionRef = useRef<Range | null>(null);
  const fontMenuRef = useRef<HTMLDivElement>(null);
  const colorMenuRef = useRef<HTMLDivElement>(null);
  const [isFontMenuOpen, setIsFontMenuOpen] = useState(false);
  const [isColorMenuOpen, setIsColorMenuOpen] = useState(false);
  const [selectedColor, setSelectedColor] = useState("#000000");
  const normalizedValue = useMemo(() => normalizeRichTextValue(value), [value]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (document.activeElement === editor) return;
    if (editor.innerHTML !== normalizedValue.html) {
      editor.innerHTML = normalizedValue.html;
    }
  }, [normalizedValue.html]);

  const syncValue = (normalizeDom = false) => {
    const editor = editorRef.current;
    if (!editor) return;

    const normalized = normalizeRichTextValue(editor.innerHTML);
    if (normalizeDom && editor.innerHTML !== normalized.html) {
      editor.innerHTML = normalized.html;
    }

    onChange(normalized.html, normalized.plainText);
  };

  useEffect(() => {
    const handleForceSave = () => {
      const editor = editorRef.current;
      if (!editor) return;
      // Only report a change when the text really differs from what the report already holds.
      // Flushing an untouched field must not mark the report as edited (an idle tab must never save).
      if (normalizeRichTextValue(editor.innerHTML).html === normalizedValue.html) return;
      syncValue(true);
    };

    window.addEventListener("proofit-force-rich-text-save", handleForceSave);
    return () => {
      window.removeEventListener("proofit-force-rich-text-save", handleForceSave);
    };
  });

  useEffect(() => {
    if (!isFontMenuOpen && !isColorMenuOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (fontMenuRef.current?.contains(event.target as Node)) return;
      if (colorMenuRef.current?.contains(event.target as Node)) return;
      setIsFontMenuOpen(false);
      setIsColorMenuOpen(false);
    };

    window.addEventListener("pointerdown", handlePointerDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [isColorMenuOpen, isFontMenuOpen]);

  const saveSelection = () => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return;

    const editor = editorRef.current;
    const range = selection.getRangeAt(0);
    if (!editor?.contains(range.commonAncestorContainer)) return;
    selectionRef.current = range.cloneRange();
  };

  const restoreSelection = () => {
    const selection = window.getSelection();
    const range = selectionRef.current;
    const editor = editorRef.current;
    if (!selection || !range || !editor) return;

    editor.focus();
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const runCommand = (command: string, value?: string) => {
    const editor = editorRef.current;
    if (!editor) return;

    restoreSelection();
    document.execCommand("styleWithCSS", false, command === "fontSize" ? "false" : "true");
    document.execCommand(command, false, value);
    saveSelection();
    syncValue(true);
  };

  const applyFontSize = (value: string) => {
    const editor = editorRef.current;
    if (!editor) return;

    restoreSelection();
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand("fontSize", false, value);
    saveSelection();
    syncValue(true);
    setIsFontMenuOpen(false);
  };

  const applyTextColor = (value: string) => {
    const editor = editorRef.current;
    if (!editor) return;

    restoreSelection();
    document.execCommand("styleWithCSS", false, "true");
    document.execCommand("foreColor", false, value);
    saveSelection();
    syncValue(true);
    setSelectedColor(value);
    setIsColorMenuOpen(false);
  };

  const handleToolbarMouseDown = (event: MouseEvent) => {
    event.preventDefault();
    saveSelection();
  };

  const handleToolbarPointerDown = () => {
    saveSelection();
  };

  const handleBlur = () => {
    saveSelection();
    syncValue(true);
  };

  const getSelectedTableCell = () => {
    const selection = window.getSelection();
    const anchorNode = selection?.anchorNode;
    const anchorElement =
      anchorNode instanceof HTMLElement
        ? anchorNode
        : anchorNode?.parentElement || null;

    return anchorElement?.closest("td, th") as HTMLTableCellElement | null;
  };

  const createTableCell = (tagName: "td" | "th") => {
    const cell = document.createElement(tagName);
    cell.appendChild(document.createElement("br"));
    return cell;
  };

  const updateTable = (updater: (cell: HTMLTableCellElement, table: HTMLTableElement) => void) => {
    restoreSelection();
    const cell = getSelectedTableCell();
    const table = cell?.closest("table");
    if (!cell || !(table instanceof HTMLTableElement)) return;

    updater(cell, table);
    saveSelection();
    syncValue(true);
  };

  const insertTable = () => {
    const editor = editorRef.current;
    if (!editor) return;

    restoreSelection();
    const selection = window.getSelection();
    if (!selection) return;

    let range: Range;
    if (selection.rangeCount > 0) {
      range = selection.getRangeAt(0);
    } else {
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }

    if (!editor.contains(range.commonAncestorContainer)) {
      range.selectNodeContents(editor);
      range.collapse(false);
    }

    const table = document.createElement("table");
    const tbody = document.createElement("tbody");

    const headerRow = document.createElement("tr");
    const headerOne = createTableCell("th");
    headerOne.textContent = "Header 1";
    const headerTwo = createTableCell("th");
    headerTwo.textContent = "Header 2";
    headerRow.append(headerOne, headerTwo);

    const bodyRow = document.createElement("tr");
    bodyRow.append(createTableCell("td"), createTableCell("td"));

    tbody.append(headerRow, bodyRow);
    table.appendChild(tbody);

    const spacerParagraph = document.createElement("p");
    spacerParagraph.appendChild(document.createElement("br"));

    const fragment = document.createDocumentFragment();
    fragment.append(table, spacerParagraph);

    range.deleteContents();
    range.insertNode(fragment);

    const firstEditableCell = bodyRow.cells[0];
    const nextRange = document.createRange();
    nextRange.selectNodeContents(firstEditableCell);
    nextRange.collapse(true);
    selection.removeAllRanges();
    selection.addRange(nextRange);
    saveSelection();
    syncValue(true);
  };

  const addTableRow = () => {
    updateTable((cell) => {
      const row = cell.parentElement;
      if (!(row instanceof HTMLTableRowElement)) return;
      const nextRow = document.createElement("tr");
      const cells = Array.from(row.cells);

      cells.forEach((existingCell) => {
        nextRow.appendChild(createTableCell(existingCell.tagName.toLowerCase() === "th" ? "th" : "td"));
      });

      row.insertAdjacentElement("afterend", nextRow);
    });
  };

  const addTableColumn = () => {
    updateTable((cell, table) => {
      const row = cell.parentElement;
      if (!(row instanceof HTMLTableRowElement)) return;
      const columnIndex = Array.from(row.cells).indexOf(cell);

      Array.from(table.rows).forEach((tableRow) => {
        const referenceCell = tableRow.cells[columnIndex];
        const nextCell = createTableCell(referenceCell?.tagName.toLowerCase() === "th" ? "th" : "td");
        if (referenceCell?.nextSibling) {
          tableRow.insertBefore(nextCell, referenceCell.nextSibling);
        } else {
          tableRow.appendChild(nextCell);
        }
      });
    });
  };

  const removeTableRow = () => {
    updateTable((cell, table) => {
      const row = cell.parentElement;
      if (!(row instanceof HTMLTableRowElement)) return;

      if (table.rows.length <= 1) {
        table.remove();
        return;
      }

      row.remove();
    });
  };

  const removeTableColumn = () => {
    updateTable((cell, table) => {
      const row = cell.parentElement;
      if (!(row instanceof HTMLTableRowElement)) return;
      const columnIndex = Array.from(row.cells).indexOf(cell);

      if (row.cells.length <= 1) {
        table.remove();
        return;
      }

      Array.from(table.rows).forEach((tableRow) => {
        tableRow.cells[columnIndex]?.remove();
      });
    });
  };

  return (
    <div className={`rounded-xl border border-slate-200 bg-white overflow-hidden ${className}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
        <div ref={fontMenuRef} className="relative">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-w-24 justify-between"
            onMouseDown={handleToolbarMouseDown}
            onClick={() => setIsFontMenuOpen((current) => !current)}
          >
            Font size
          </Button>
          {isFontMenuOpen && (
            <div className="absolute left-0 top-10 z-20 min-w-24 rounded-md border border-slate-200 bg-white p-1 shadow-lg">
              {FONT_SIZE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="flex w-full items-center rounded px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100"
                  onMouseDown={handleToolbarMouseDown}
                  onClick={() => applyFontSize(option.value)}
                >
                  {option.label} pt
                </button>
              ))}
            </div>
          )}
        </div>

        <div ref={colorMenuRef} className="relative">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-w-24 justify-between"
            onMouseDown={handleToolbarMouseDown}
            onClick={() => setIsColorMenuOpen((current) => !current)}
          >
            <span className="flex items-center gap-2">
              Color
              <span
                className="h-3 w-3 rounded-full border border-slate-300"
                style={{ backgroundColor: selectedColor }}
              />
            </span>
          </Button>
          {isColorMenuOpen && (
            <div className="absolute left-0 top-10 z-20 w-40 rounded-md border border-slate-200 bg-white p-2 shadow-lg">
              <div className="grid grid-cols-5 gap-2">
                {TEXT_COLOR_OPTIONS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className="h-6 w-6 rounded-full border border-slate-200"
                    style={{ backgroundColor: color }}
                    onMouseDown={handleToolbarMouseDown}
                    onClick={() => applyTextColor(color)}
                    aria-label={`Apply color ${color}`}
                  />
                ))}
              </div>
            </div>
          )}
        </div>

        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={() => runCommand("bold")}>
          <Bold className="w-4 h-4" />
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={() => runCommand("underline")}>
          <Underline className="w-4 h-4" />
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={() => runCommand("justifyLeft")}>
          <AlignLeft className="w-4 h-4" />
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={() => runCommand("justifyCenter")}>
          <AlignCenter className="w-4 h-4" />
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={() => runCommand("justifyRight")}>
          <AlignRight className="w-4 h-4" />
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={() => runCommand("justifyFull")}>
          <AlignJustify className="w-4 h-4" />
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={() => runCommand("insertUnorderedList")}>
          <List className="w-4 h-4" />
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={insertTable}>
          Tbl
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={addTableRow}>
          +Row
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={addTableColumn}>
          +Col
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={removeTableRow}>
          -Row
        </Button>
        <Button type="button" variant="outline" size="sm" onMouseDown={handleToolbarMouseDown} onClick={removeTableColumn}>
          -Col
        </Button>
      </div>

      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        onInput={() => syncValue()}
        onBlur={handleBlur}
        onKeyUp={saveSelection}
        onMouseUp={saveSelection}
        data-placeholder={placeholder}
        className={[
          "min-h-32 bg-white px-4 py-3 text-[14px] text-black [text-align:justify] outline-none",
          "empty:before:text-slate-400 empty:before:content-[attr(data-placeholder)]",
          "[&_p]:mb-2 [&_p:last-child]:mb-0 [&_ul]:mb-2 [&_ul]:list-disc [&_ul]:pl-5 [&_li]:mb-1",
          "[&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_table]:text-sm",
          "[&_th]:border [&_th]:border-slate-300 [&_th]:bg-slate-100 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left",
          "[&_td]:border [&_td]:border-slate-300 [&_td]:px-3 [&_td]:py-2 [&_td]:align-top",
        ].join(" ")}
      />
    </div>
  );
}
