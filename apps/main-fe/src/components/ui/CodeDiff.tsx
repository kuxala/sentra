import type { CSSProperties } from "react";
import type { DiffLine } from "../../mission-control/types";
import { Icon } from "./Icon";

export interface CodeDiffProps {
  file?: string;
  additions?: number;
  deletions?: number;
  lines?: DiffLine[];
  maxHeight?: number | string;
  className?: string;
}

interface DiffLineClasses {
  row: string;
  ink: string;
  marker: string;
}

const LINE_CLASSES: Record<DiffLine["type"], DiffLineClasses> = {
  add: { row: "bg-diff-add-bg", ink: "text-diff-add-fg", marker: "+" },
  del: { row: "bg-diff-del-bg", ink: "text-diff-del-fg", marker: "−" },
  hunk: { row: "bg-info/6", ink: "text-info", marker: "" },
  ctx: { row: "bg-transparent", ink: "text-secondary", marker: "" },
};

export function CodeDiff({ file, additions, deletions, lines = [], maxHeight, className = "" }: CodeDiffProps) {
  const addedCount = additions !== undefined ? additions : lines.filter((line) => line.type === "add").length;
  const deletedCount = deletions !== undefined ? deletions : lines.filter((line) => line.type === "del").length;
  const bodyStyle: CSSProperties = { maxHeight };
  return (
    <div className={`overflow-hidden rounded-md bg-sunken inset-ring-1 inset-ring-default ${className}`}>
      {file ? (
        <div className="flex h-[30px] items-center gap-[7px] border-b border-subtle bg-panel px-2.5">
          <Icon name="file-code-2" size={13} className="text-tertiary" />
          <span className="font-mono text-[11.5px] leading-none text-primary">{file}</span>
          <span className="flex-1" />
          <span className="font-mono text-xs font-medium leading-none text-diff-add-fg">+{addedCount}</span>
          <span className="font-mono text-xs font-medium leading-none text-diff-del-fg">{"−"}{deletedCount}</span>
        </div>
      ) : null}
      <div className="overflow-auto py-1" style={bodyStyle}>
        {lines.map((line, index) => {
          const classes = LINE_CLASSES[line.type];
          return (
            <div key={index} className={`grid grid-cols-[38px_14px_1fr] font-mono text-[11.5px] leading-[19px] ${classes.row}`}>
              <span className="select-none pr-2 text-right text-disabled">{line.type === "hunk" ? "" : line.n || ""}</span>
              <span className={`select-none ${classes.ink}`}>{classes.marker}</span>
              <span className={`whitespace-pre pr-3 ${classes.ink}`}>{line.text}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
