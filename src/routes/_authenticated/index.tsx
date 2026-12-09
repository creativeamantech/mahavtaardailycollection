import { useFeatureEnabled } from "@/hooks/useAppConfig";
import {
  NotificationPanel,
  toDirectDriveUrl,
  toDriveViewUrl,
} from "@/components/NotificationPanel";
import { PortalTimingsPanel } from "@/components/PortalTimingsPanel";
import { HoldCasesPanel } from "@/components/HoldCasesPanel";
import { PTPsPanel } from "@/components/PTPsPanel";
import { SensitiveCasesPanel } from "@/components/SensitiveCasesPanel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getCurrentSession } from "@/lib/auth.functions";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { toast } from "sonner";
import { EXECUTIVES, formatAmount, nowTime, todayISO } from "@/lib/executives";
import {
  getCollections,
  markConflictRows,
  saveCollection,
  uploadReceiptImage,
} from "@/lib/mahavtaar.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { getExcludedLoanNumbers } from "@/lib/excluded-loans.functions";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/")({
  head: () => ({
    meta: [
      { title: "Mahavtaar Daily Collection" },
      {
        name: "description",
        content:
          "Record daily loan collections by executive with instant confirmation and printable receipts.",
      },
      { property: "og:title", content: "Mahavtaar Daily Collection" },
      {
        property: "og:description",
        content:
          "Record daily loan collections by executive with instant confirmation and printable receipts.",
      },
    ],
  }),
  component: EntryPage,
});

type Receipt = {
  executive: string;
  loanId: string;
  amount: number;
  date: string;
  time: string;
  entryDate: string;
  entryType: "Normal" | "Previous Paid File";
  settlement: boolean;
  settlementType?: "No" | "Settlement" | "Foreclosure";
  receiptLink?: string;
};

type ExistingEntry = {
  row: number;
  executive: string;
  loanId: string;
  amount: number;
  date: string;
  time: string;
  entryType?: string;
  receiptLinks?: string[];
};

function normaliseLoanId(v: string) {
  return String(v ?? "")
    .replace(/^['`\u2018\u2019]+/, "")
    .trim()
    .toUpperCase();
}

async function fileToBase64(file: File) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function EntryPage() {
  const today = todayISO();
  const yesterday = todayISO(new Date(Date.now() - 86400000));
  const [executive, setExecutive] = useState("");
  const getSession = useServerFn(getCurrentSession);
  const { data: session } = useQuery({
    queryKey: ["auth-session"],
    queryFn: () => getSession(),
    staleTime: 30_000,
  });
  useEffect(() => {
    if (session?.role === "Executive") setExecutive(session.name);
  }, [session]);
  const [loanId, setLoanId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [time, setTime] = useState("");
  useEffect(() => {
    setTime(nowTime());
  }, []);
  const [confirmed, setConfirmed] = useState(false);
  const [isPrevious, setIsPrevious] = useState(false);
  const [settlementType, setSettlementType] = useState<"No" | "Settlement" | "Foreclosure">("No");
  const [showSettlementPrompt, setShowSettlementPrompt] = useState(false);
  const [settlementStep, setSettlementStep] = useState<"ask" | "choose">("ask");
  const [prevConfirmed, setPrevConfirmed] = useState(false);

  const [prevDate, setPrevDate] = useState("");
  const [showConfirm, setShowConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const receiptRef = useRef<HTMLDivElement>(null);
  const qc = useQueryClient();

  const save = useServerFn(saveCollection);
  const uploadReceipt = useServerFn(uploadReceiptImage);
  const fetchCollections = useServerFn(getCollections);
  const fetchExcludedLoans = useServerFn(getExcludedLoanNumbers);
  const { data: excludedLoanRecords = [] } = useQuery({
    queryKey: ["excluded-loan-numbers"],
    queryFn: () => fetchExcludedLoans(),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const flagConflicts = useServerFn(markConflictRows);
  const { data: rawExisting = [], refetch: refetchCollections } = useQuery({
    queryKey: ["collections"],
    queryFn: async () => {
      const res = await fetchCollections();
      return Array.isArray(res) ? res : [];
    },
    staleTime: 60_000,
  });
  const existing = useMemo(() => (Array.isArray(rawExisting) ? rawExisting : []), [rawExisting]);

  // Show the latest saved Collections rows directly on the entry screen.
  const recentEntries = useMemo(
    () =>
      (
        existing as (ExistingEntry & {
          createdAt?: string;
          entryType?: string;
          status?: string;
        })[]
      )
        .filter((entry) => entry.executive && entry.loanId && Number(entry.amount) > 0)
        .sort((a, b) => {
          const timeDiff =
            (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0);
          return timeDiff || b.row - a.row;
        })
        .slice(0, 8),
    [existing],
  );
  const [receipts, setReceipts] = useState<{ name: string; link: string }[]>([]);
  const [pendingFiles, setPendingFiles] = useState<{ file: File; preview: string }[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [fileKey, setFileKey] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [remark, setRemark] = useState("");
  const receiptLink = receipts.length > 0 ? receipts[0]!.link : "";

  function addPendingFiles(fileList: Iterable<File> | null) {
    setUploadError("");
    const files = Array.from(fileList ?? []).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) {
      setUploadError("Please select only image files.");
      return;
    }
    setPendingFiles((prev) =>
      [...prev, ...files.map((file) => ({ file, preview: URL.createObjectURL(file) }))].slice(
        0,
        10,
      ),
    );
    setFileKey((k) => k + 1);
  }

  function removePendingFile(preview: string) {
    URL.revokeObjectURL(preview);
    setPendingFiles((prev) => {
      const next = prev.filter((p) => p.preview !== preview);
      return next;
    });
  }

  function removeUploadedReceipt(link: string) {
    setReceipts((prev) => {
      const next = prev.filter((r) => r.link !== link);
      return next;
    });
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (uploading) return;
    addPendingFiles(e.dataTransfer.files);
  }

  async function uploadPendingFiles() {
    setUploadError("");
    if (pendingFiles.length === 0) return;
    if (loanId.trim() === "") {
      setUploadError("Enter the Loan Number before uploading receipt images.");
      return;
    }
    setUploading(true);
    const uploaded: { name: string; link: string }[] = [];
    try {
      for (const { file } of pendingFiles) {
        const base64 = await fileToBase64(file);
        const res = (await uploadReceipt({
          data: {
            loanNumber: loanId.trim(),
            name: file.name || "receipt.jpg",
            mimeType: file.type,
            base64,
          } as never,
        })) as { link: string };
        uploaded.push({ name: file.name || "receipt", link: res.link });
      }
      setReceipts((prev) => [...prev, ...uploaded].slice(0, 10));
      pendingFiles.forEach((p) => URL.revokeObjectURL(p.preview));
      setPendingFiles([]);
      toast.success(`${uploaded.length} receipt(s) uploaded to Google Drive`);
    } catch (e) {
      setUploadError(
        e instanceof Error ? e.message : "Upload failed. Please upload the receipt image again.",
      );
      toast.error("Receipt upload failed. Please upload the receipt image again.");
    } finally {
      setUploading(false);
    }
  }

  const amountNum = useMemo(() => Number(amount), [amount]);
  const prevDateValid = prevDate !== "" && prevDate < today;
  const paymentDate = isPrevious ? prevDate : today;
  const remarkWords = remark.trim().split(/\s+/).filter(Boolean).length;
  const remarksOn = useFeatureEnabled("remarks");
  const remarkValid = remarksOn && remarkWords > 3;
  const proofValid = receiptLink !== "" || remarkValid;
  const valid =
    executive !== "" &&
    loanId.trim() !== "" &&
    amountNum > 0 &&
    confirmed &&
    !saving &&
    !uploading &&
    proofValid &&
    (!isPrevious || (prevDateValid && prevConfirmed));

  const normLoanId = normaliseLoanId(loanId);
  const excludedLoanIds = useMemo(
    () =>
      new Set(
        excludedLoanRecords
          .filter((r) => r.status.toLowerCase() === "active")
          .map((r) => normaliseLoanId(r.loanNumber)),
      ),
    [excludedLoanRecords],
  );
  const isExcludedLoan = normLoanId !== "" && excludedLoanIds.has(normLoanId);
  const matches = useMemo(() => {
    if (normLoanId === "" || !(amountNum > 0)) return [] as ExistingEntry[];
    return (existing as ExistingEntry[]).filter(
      (c) => normaliseLoanId(c.loanId) === normLoanId && Number(c.amount) === amountNum,
    );
  }, [existing, normLoanId, amountNum]);
  const duplicates = useMemo(
    () => matches.filter((m) => m.executive.trim() === executive.trim()),
    [matches, executive],
  );
  const conflicts = useMemo(
    () => matches.filter((m) => m.executive.trim() !== executive.trim()),
    [matches, executive],
  );

  async function startSubmitFlow() {
    if (!valid) return;
    setTime(nowTime());
    // Refresh right before submission so the check uses the latest data.
    await refetchCollections();
    setSettlementStep("ask");
    setShowSettlementPrompt(true);
  }

  function handleSettlementNo() {
    setSettlementType("No");
    setShowSettlementPrompt(false);
    setShowConfirm(true);
  }

  function handleSettlementChoice(choice: "Settlement" | "Foreclosure") {
    setSettlementType(choice);
    setShowSettlementPrompt(false);
    setShowConfirm(true);
  }

  async function doSave() {
    setSaving(true);
    try {
      const entry = {
        executive,
        loanId: loanId.trim(),
        amount: amountNum,
        date: paymentDate,
        time,
        entryDate: today,
        entryType: (isPrevious ? "Previous Paid File" : "Normal") as
          "Normal" | "Previous Paid File",
        settlement: settlementType === "Settlement",
        settlementType,
      };
      const saved = (await save({
        data: {
          ...entry,
          receiptLinks: receipts.map((r) => r.link),
          remark: receiptLink === "" ? remark.trim() : "",
        } as never,
      })) as { row?: number; metadataWarning?: boolean };

      if (conflicts.length > 0) {
        const rows = [
          ...conflicts.map((c) => c.row).filter((r) => r > 1),
          ...(saved?.row && saved.row > 1 ? [saved.row] : []),
        ];
        if (rows.length > 0) {
          try {
            await flagConflicts({ data: { rows } as never });
            toast.warning("Payment conflict marked in red in the Google Sheet");
          } catch {
            toast.error("Saved, but the conflict could not be marked in the sheet");
          }
        }
      }
      setReceipt({ ...entry, receiptLink });
      qc.invalidateQueries({ queryKey: ["collections"] });
      qc.invalidateQueries({ queryKey: ["report-bundle"] });
      setShowConfirm(false);

      setExecutive(session?.role === "Executive" ? session.name : "");
      setLoanId("");
      setAmount("");
      setConfirmed(false);
      setDate(today);
      setIsPrevious(false);
      setSettlementType("No");
      setPrevConfirmed(false);
      setPrevDate("");
      pendingFiles.forEach((p) => URL.revokeObjectURL(p.preview));
      setPendingFiles([]);
      setReceipts([]);
      setRemark("");
      setUploadError("");
      setFileKey((k) => k + 1);
      if (saved?.metadataWarning) {
        toast.warning(
          `Payment saved in Collections row ${saved.row ?? "unknown"}, but receipt/remark details could not be linked. Do not submit this payment again; contact Admin to repair the receipt link.`,
          { duration: 10000 },
        );
      } else if (isExcludedLoan) {
        toast.warning("Entry saved, but this loan number is excluded from all collection reports.");
      } else {
        toast.success("Entry saved");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save entry");
    } finally {
      setSaving(false);
    }
  }

  async function downloadPdf() {
    if (!receipt) return;
    const { jsPDF } = await import("jspdf");
    const doc = new jsPDF({ unit: "pt", format: "a5" });
    doc.setFontSize(18);
    doc.text("Mahavtaar Daily Collection", 40, 60);
    doc.setFontSize(13);
    doc.text("Payment Receipt", 40, 84);
    const lines: [string, string][] = [
      ["Executive Name", receipt.executive],
      ["Loan ID", receipt.loanId],
      ["Amount", `Rs. ${receipt.amount.toLocaleString("en-IN")}`],
      ["Payment Date", receipt.date],
      ["Entry Date", receipt.entryDate],
      ["Entry Time", receipt.time],
      ["Entry Type", receipt.entryType],
      [
        "Settlement / Foreclosure",
        receipt.settlementType || (receipt.settlement ? "Settlement" : "No"),
      ],
      ["Status", "Confirmed"],
    ];
    let y = 120;
    lines.forEach(([k, v]) => {
      doc.setFontSize(11);
      doc.text(k, 40, y);
      doc.setFontSize(13);
      doc.text(String(v), 180, y);
      y += 28;
    });
    doc.save(`receipt-${receipt.loanId}.pdf`);
  }

  return (
    <main className="mx-auto w-full max-w-[1440px] min-w-0 px-3 pb-20 pt-4 text-foreground sm:px-5 sm:pt-6 lg:px-8 lg:pb-16">
      <NotificationPanel className="mb-4" />
      <PortalTimingsPanel className="mb-5" />
      <div className="relative mb-5 overflow-hidden rounded-2xl border border-border bg-card p-5 text-foreground shadow-[0_6px_22px_rgba(40,20,94,0.045)] sm:mb-6 sm:rounded-xl sm:p-6 lg:p-7">
        <div
          aria-hidden="true"
          className="mahavtaar-spectrum-bar absolute inset-x-0 top-0 h-[3px]"
        />
        <div className="relative">
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-[#6e287f]">
            Mahavtaar Enterprises · Daily Operations
          </p>
          <h1 className="mt-1.5 text-2xl font-extrabold tracking-tight text-[#28145e] sm:text-3xl">
            Collection Entry
          </h1>
          <p className="mt-1 text-sm leading-6 text-muted-foreground sm:text-base">
            Record and verify a payment collected by an executive.
          </p>
        </div>
      </div>

      <Tabs defaultValue="collection" className="w-full">
        <TabsList className="grid h-auto w-full grid-cols-2 gap-1 rounded-2xl border border-border bg-card p-1.5 shadow-[0_4px_16px_rgba(40,20,94,0.038)] sm:grid-cols-5 sm:gap-2">
          <TabsTrigger
            value="collection"
            className="min-h-11 w-full justify-center rounded-xl px-3 py-2 text-sm font-semibold leading-5 data-[state=active]:border data-[state=active]:border-[#edd068] data-[state=active]:bg-[#fef8e2] data-[state=active]:text-[#28145e] data-[state=active]:shadow-xs"
          >
            Collection Entry
          </TabsTrigger>
          <TabsTrigger
            value="hold"
            className="min-h-11 w-full justify-center rounded-xl px-3 py-2 text-sm font-semibold leading-5 data-[state=active]:border data-[state=active]:border-[#edd068] data-[state=active]:bg-[#fef8e2] data-[state=active]:text-[#28145e] data-[state=active]:shadow-xs"
          >
            Hold Cases
          </TabsTrigger>
          <TabsTrigger
            value="ptps"
            className="min-h-11 w-full justify-center rounded-xl px-3 py-2 text-sm font-semibold leading-5 data-[state=active]:border data-[state=active]:border-[#edd068] data-[state=active]:bg-[#fef8e2] data-[state=active]:text-[#28145e] data-[state=active]:shadow-xs"
          >
            PTPs
          </TabsTrigger>
          <TabsTrigger
            value="sensitive"
            className="min-h-11 w-full justify-center rounded-xl px-3 py-2 text-sm font-semibold leading-5 data-[state=active]:border data-[state=active]:border-[#edd068] data-[state=active]:bg-[#fef8e2] data-[state=active]:text-[#28145e] data-[state=active]:shadow-xs"
          >
            Sensitive Cases
          </TabsTrigger>
          <TabsTrigger
            value="bulk"
            className="min-h-11 w-full justify-center rounded-xl px-3 py-2 text-sm font-semibold leading-5 data-[state=active]:border data-[state=active]:border-[#edd068] data-[state=active]:bg-[#fef8e2] data-[state=active]:text-[#28145e] data-[state=active]:shadow-xs"
          >
            Bulk Entry
          </TabsTrigger>
        </TabsList>
        <TabsContent value="collection">
          <div className="mt-4 grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start">
            <div
              className={`grid min-w-0 grid-cols-1 gap-5 rounded-xl border border-border bg-card p-4 shadow-[0_4px_18px_rgba(40,20,94,0.038)] sm:gap-6 sm:p-6 lg:grid-cols-2 lg:gap-x-7 lg:gap-y-6 lg:p-7 ${
                conflicts.length > 0
                  ? "border-red-500 bg-red-50"
                  : duplicates.length > 0
                    ? "border-amber-500 bg-amber-50"
                    : ""
              }`}
            >
              <div className="space-y-2">
                <Label className="text-sm font-semibold text-foreground sm:text-base">
                  Executive Name
                </Label>
                <Select
                  value={executive}
                  onValueChange={setExecutive}
                  disabled={session?.role !== "Admin"}
                >
                  <SelectTrigger className="h-12 w-full rounded-xl border-input bg-card px-3 text-base shadow-none focus-visible:ring-2 focus-visible:ring-ring/30">
                    <SelectValue placeholder="Select executive" />
                  </SelectTrigger>
                  <SelectContent>
                    {EXECUTIVES.map((e) => (
                      <SelectItem key={e} value={e} className="text-base">
                        {e}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label
                  className="text-sm font-semibold text-[#343a43] sm:text-base"
                  htmlFor="loanId"
                >
                  Loan ID / Loan Number
                </Label>
                <Input
                  id="loanId"
                  className={`h-12 w-full rounded-xl border-[#d9dee6] bg-white text-base shadow-none focus-visible:ring-2 focus-visible:ring-[#e8b82e]/50 ${isExcludedLoan ? "font-semibold text-orange-600" : ""}`}
                  value={loanId}
                  maxLength={60}
                  onChange={(e) => setLoanId(e.target.value)}
                  placeholder="Enter loan number"
                />
                {isExcludedLoan && (
                  <div
                    className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm font-medium text-amber-900"
                    role="alert"
                  >
                    This loan number is on the Excluded Loan Numbers list. You may record the entry,
                    but it will not count toward collection totals, executive performance, payment
                    counts, averages, or reports.
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <Label
                  className="text-sm font-semibold text-[#343a43] sm:text-base"
                  htmlFor="amount"
                >
                  Amount
                </Label>
                <Input
                  id="amount"
                  type="number"
                  inputMode="decimal"
                  min={1}
                  className="h-12 w-full rounded-xl border-[#d9dee6] bg-white px-3 text-base shadow-none focus-visible:ring-2 focus-visible:ring-[#e8b82e]/50"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0"
                />
              </div>

              <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-xl border border-[#e1e5eb] bg-[#f8f9fb] p-4 lg:col-span-2">
                <Checkbox
                  checked={isPrevious}
                  onCheckedChange={(v) => {
                    const on = v === true;
                    setIsPrevious(on);
                    if (!on) {
                      setPrevDate("");
                      setPrevConfirmed(false);
                    }
                  }}
                  className="mt-1 size-5"
                />
                <span className="text-base leading-snug">
                  This payment belongs to a Previous Paid File (Next-Day Entry)
                </span>
              </label>

              {isPrevious && (
                <div className="min-w-0 space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 lg:col-span-2">
                  <p className="text-sm leading-snug text-amber-900">
                    This payment will be counted on the selected Original Payment Date, while
                    today&apos;s date will be stored as the Entry Date for audit purposes.
                  </p>
                  <div className="space-y-2">
                    <Label
                      className="text-sm font-semibold text-[#343a43] sm:text-base"
                      htmlFor="prevDate"
                    >
                      Original Payment Date
                    </Label>
                    <Input
                      id="prevDate"
                      type="date"
                      max={yesterday}
                      className="h-12 w-full rounded-xl border-[#d9dee6] bg-white text-base"
                      value={prevDate}
                      onChange={(e) => setPrevDate(e.target.value)}
                    />
                    {prevDate !== "" && !prevDateValid && (
                      <p className="text-sm font-medium text-destructive">
                        Select a date earlier than today. Today and future dates are not allowed.
                      </p>
                    )}
                  </div>
                  <label className="flex cursor-pointer items-start gap-3">
                    <Checkbox
                      checked={prevConfirmed}
                      onCheckedChange={(v) => setPrevConfirmed(v === true)}
                      className="mt-1 size-5"
                    />
                    <span className="text-sm leading-snug text-amber-900">
                      I confirm that this payment actually belongs to the selected previous payment
                      date and is being entered today because it was received in a later paid file.
                    </span>
                  </label>
                </div>
              )}

              <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label
                    className="text-sm font-semibold text-[#343a43] sm:text-base"
                    htmlFor="date"
                  >
                    {isPrevious ? "Payment Date" : "Date"}
                  </Label>
                  <Input
                    id="date"
                    type="date"
                    className="h-12 text-base"
                    value={paymentDate}
                    readOnly
                  />
                </div>
                <div className="space-y-2">
                  <Label
                    className="text-sm font-semibold text-[#343a43] sm:text-base"
                    htmlFor="time"
                  >
                    Time
                  </Label>
                  <Input
                    id="time"
                    className="h-12 w-full rounded-xl border-[#d9dee6] bg-white text-base"
                    value={time}
                    readOnly
                  />
                </div>
              </div>

              <div className="min-w-0 space-y-2 lg:col-span-2">
                <Label
                  className="text-sm font-semibold text-[#343a43] sm:text-base"
                  htmlFor="receiptImage"
                >
                  Payment Receipt Images (multiple allowed)
                </Label>
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="Receipt image drop zone"
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!uploading) setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={handleDrop}
                  onClick={() => document.getElementById("receiptImage")?.click()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ")
                      document.getElementById("receiptImage")?.click();
                  }}
                  className={`flex min-h-36 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-5 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e8b82e] lg:col-span-2 ${
                    dragOver
                      ? "border-primary bg-primary/10"
                      : "border-muted-foreground/30 bg-muted/30"
                  }`}
                >
                  <p className="text-base font-medium">
                    {dragOver ? "Drop receipt images here" : "Drag & drop receipt images here"}
                  </p>
                  <p className="text-sm text-muted-foreground">or tap to choose images</p>
                </div>
                <Input
                  id="receiptImage"
                  key={fileKey}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  disabled={uploading}
                  onChange={(e) => addPendingFiles(e.target.files)}
                />
                {pendingFiles.length > 0 && (
                  <div className="space-y-2">
                    <ul className="grid grid-cols-3 gap-2">
                      {pendingFiles.map((p) => (
                        <li key={p.preview} className="relative">
                          <img
                            src={p.preview}
                            alt={p.file.name}
                            loading="lazy"
                            decoding="async"
                            className="h-20 w-full rounded-lg border object-cover"
                          />
                          <button
                            type="button"
                            aria-label={`Remove ${p.file.name}`}
                            onClick={() => removePendingFile(p.preview)}
                            className="absolute -right-1.5 -top-1.5 flex size-6 items-center justify-center rounded-full bg-destructive text-xs font-bold text-destructive-foreground"
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 w-full text-base"
                      disabled={uploading}
                      onClick={uploadPendingFiles}
                    >
                      {uploading
                        ? "Uploading..."
                        : `Upload ${pendingFiles.length} receipt image${pendingFiles.length > 1 ? "s" : ""}`}
                    </Button>
                  </div>
                )}
                {receipts.length > 0 && (
                  <ul className="space-y-1 text-sm font-medium text-green-700">
                    {receipts.map((r) => (
                      <li key={r.link} className="flex items-center justify-between gap-2">
                        <span>
                          Uploaded: {r.name} ·{" "}
                          <a href={r.link} target="_blank" rel="noreferrer" className="underline">
                            View on Drive
                          </a>
                        </span>
                        <button
                          type="button"
                          aria-label={`Remove uploaded ${r.name}`}
                          onClick={() => removeUploadedReceipt(r.link)}
                          className="text-destructive underline"
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {uploadError !== "" && (
                  <p className="text-sm font-medium text-destructive">{uploadError}</p>
                )}
              </div>

              {remarksOn && (
                <div className="min-w-0 space-y-2 lg:col-span-2">
                  <Label
                    className="text-sm font-semibold text-[#343a43] sm:text-base"
                    htmlFor="remark"
                  >
                    Remark (only if receipt image is not available)
                  </Label>
                  <Input
                    id="remark"
                    className="h-12 text-base"
                    maxLength={200}
                    value={remark}
                    onChange={(e) => setRemark(e.target.value)}
                    placeholder="e.g. Receipt not received from customer"
                    disabled={receiptLink !== ""}
                  />
                  {receiptLink === "" && remark.trim() !== "" && !remarkValid && (
                    <p className="text-sm font-medium text-destructive">
                      Remark must have more than 3 words.
                    </p>
                  )}
                </div>
              )}

              <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-xl border border-[#e1e5eb] bg-[#f8f9fb] p-4 lg:col-span-2">
                <Checkbox
                  checked={confirmed}
                  onCheckedChange={(v) => setConfirmed(v === true)}
                  className="mt-1 size-5"
                />
                <span className="text-base leading-snug">
                  I confirm this is not ECS or Special payment, and this is the payment brought by
                  the selected executive, and amount is correct.
                </span>
              </label>

              {conflicts.length > 0 && (
                <div className="min-w-0 space-y-2 rounded-xl border-2 border-red-500 bg-red-50 p-4 lg:col-span-2">
                  <p className="text-base font-bold text-red-700">
                    PAYMENT CONFLICT: This Loan ID already has the same payment amount entered by
                    another Executive.
                  </p>
                  <ul className="space-y-2 text-sm text-red-900">
                    {conflicts.map((c, idx) => (
                      <li key={`${c.row}-${idx}`} className="rounded-md bg-white/70 p-2">
                        <div>Loan ID: {c.loanId}</div>
                        <div>Existing Executive: {c.executive}</div>
                        <div>Existing Amount: {formatAmount(c.amount)}</div>
                        <div>
                          Existing Date/Time: {c.date} {c.time}
                        </div>
                        <div>Current Executive: {executive || "-"}</div>
                        <div>Current Amount: {formatAmount(amountNum || 0)}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {conflicts.length === 0 && duplicates.length > 0 && (
                <div className="min-w-0 rounded-xl border-2 border-amber-500 bg-amber-50 p-4 lg:col-span-2">
                  <p className="text-base font-bold text-amber-800">
                    Warning: This payment is already entered for this Loan ID with the same amount.
                  </p>
                  <ul className="mt-2 space-y-1 text-sm text-amber-900">
                    {duplicates.map((d, idx) => (
                      <li key={`${d.row}-${idx}`}>
                        {d.executive} · {formatAmount(d.amount)} · {d.date} {d.time}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <Button
                className="h-14 w-full rounded-xl bg-primary text-base font-bold text-primary-foreground shadow-[0_6px_18px_rgba(93,33,114,0.22)] transition hover:bg-[#49195b] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:text-lg lg:col-span-2"
                disabled={!valid}
                onClick={startSubmitFlow}
              >
                Submit Collection Entry
              </Button>
              {!proofValid && (
                <p className="text-center text-sm leading-6 text-muted-foreground lg:col-span-2">
                  Upload a receipt image or write a remark of more than 3 words to enable Submit.
                </p>
              )}
              {!confirmed && (
                <p className="text-center text-sm text-muted-foreground">
                  Tick the confirmation to enable Submit.
                </p>
              )}
            </div>
            <aside className="hidden min-w-0 space-y-4 lg:block">
              <section className="rounded-xl border border-border bg-card p-5 shadow-[0_4px_18px_rgba(40,20,94,0.038)]">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-[#28145e]">Entry at a glance</h2>
                  <span className="text-[11px] font-bold tracking-wide text-[#6e287f]">
                    Live summary
                  </span>
                </div>
                <dl className="space-y-3 text-xs">
                  <div className="flex items-start justify-between gap-3 border-b border-border pb-2">
                    <dt className="text-muted-foreground">Executive</dt>
                    <dd className="max-w-[150px] text-right font-semibold text-foreground">
                      {executive || "Not selected"}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-3 border-b border-border pb-2">
                    <dt className="text-muted-foreground">Loan number</dt>
                    <dd className="max-w-[150px] break-all text-right font-mono font-semibold text-foreground">
                      {loanId.trim() || "Not entered"}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-3 border-b border-border pb-2">
                    <dt className="text-muted-foreground">Amount</dt>
                    <dd className="text-right font-mono font-semibold tabular-nums text-foreground">
                      {amountNum > 0 ? formatAmount(amountNum) : "—"}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-3 border-b border-border pb-2">
                    <dt className="text-muted-foreground">Payment date</dt>
                    <dd className="text-right font-mono font-semibold tabular-nums text-foreground">
                      {paymentDate}
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <dt className="text-muted-foreground">Entry type</dt>
                    <dd className="text-right font-semibold text-foreground">
                      {isPrevious ? "Previous Paid File" : "Normal"}
                    </dd>
                  </div>
                </dl>
              </section>
              <section className="rounded-xl border border-border bg-card p-5 shadow-[0_4px_18px_rgba(40,20,94,0.038)]">
                <h2 className="mb-4 text-sm font-bold text-[#28145e]">Submission checklist</h2>
                <ul className="space-y-3 text-xs">
                  <li className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Executive selected</span>
                    <span
                      className={
                        executive
                          ? "font-semibold text-emerald-700"
                          : "font-semibold text-amber-700"
                      }
                    >
                      {executive ? "Ready" : "Pending"}
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Loan number entered</span>
                    <span
                      className={
                        loanId.trim()
                          ? "font-semibold text-emerald-700"
                          : "font-semibold text-[#9a7b19]"
                      }
                    >
                      {loanId.trim() ? "Ready" : "Pending"}
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2">
                    <span className="text-[#626b76]">Amount entered</span>
                    <span
                      className={
                        amountNum > 0
                          ? "font-semibold text-emerald-700"
                          : "font-semibold text-[#9a7b19]"
                      }
                    >
                      {amountNum > 0 ? "Ready" : "Pending"}
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2">
                    <span className="text-[#626b76]">Receipt / remark</span>
                    <span
                      className={
                        proofValid
                          ? "font-semibold text-emerald-700"
                          : "font-semibold text-[#9a7b19]"
                      }
                    >
                      {proofValid ? "Ready" : "Pending"}
                    </span>
                  </li>
                  <li className="flex items-center justify-between gap-2">
                    <span className="text-[#626b76]">Confirmation</span>
                    <span
                      className={
                        confirmed
                          ? "font-semibold text-emerald-700"
                          : "font-semibold text-[#9a7b19]"
                      }
                    >
                      {confirmed ? "Ready" : "Pending"}
                    </span>
                  </li>
                </ul>
              </section>
              <div className="rounded-xl border border-[#edd068] bg-[#fef9e7] p-4 text-xs leading-5 text-[#4a3908]">
                <p className="mb-1 font-bold text-[#28145e]">Before you submit</p>
                Verify the loan number, amount and receipt proof. The final confirmation and
                existing duplicate checks remain part of the normal save process.
              </div>
            </aside>
          </div>
          <section className="mt-6 overflow-hidden rounded-xl border border-border bg-card shadow-[0_4px_18px_rgba(40,20,94,0.038)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-4 sm:px-5">
              <div>
                <h2 className="text-base font-extrabold text-[#28145e]">Recent Entries</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Latest 8 saved collection payments
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                className="h-9 text-xs"
                onClick={() => refetchCollections()}
              >
                Refresh
              </Button>
            </div>
            {recentEntries.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                No collection entries found yet.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {recentEntries.map((entry) => (
                  <div
                    key={entry.row}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:px-5"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono text-sm font-bold text-foreground">
                        {entry.loanId}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {entry.executive} · {entry.date} {entry.time}
                      </p>
                      {entry.receiptLinks?.length ? (
                        <div className="mt-3 flex flex-wrap gap-3">
                          {entry.receiptLinks.map((link, index) => (
                            <a
                              key={`${entry.row}-receipt-${index}`}
                              href={toDriveViewUrl(link)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="group flex w-20 flex-col gap-1.5"
                              aria-label={`Open receipt preview ${index + 1} for loan ${entry.loanId}`}
                              title="Tap to view full receipt"
                            >
                              <img
                                src={toDirectDriveUrl(link)}
                                alt={`Receipt ${index + 1} for loan ${entry.loanId}`}
                                loading="lazy"
                                decoding="async"
                                className="max-h-48 w-full max-w-xs rounded-lg border border-border bg-white object-contain shadow-sm transition group-hover:shadow-md"
                                onError={(event) => {
                                  event.currentTarget.style.display = "none";
                                }}
                              />
                              <span className="truncate text-center text-[10px] font-semibold text-primary">
                                Receipt
                                {(entry.receiptLinks?.length ?? 0) > 1 ? ` ${index + 1}` : ""}
                              </span>
                            </a>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-2 text-[11px] text-amber-700">No receipt attached</p>
                      )}
                    </div>
                    <p className="text-right font-mono text-sm font-extrabold tabular-nums text-[#28145e]">
                      {formatAmount(Number(entry.amount) || 0)}
                    </p>
                    <span className="col-span-2 justify-self-start text-[11px] font-semibold text-muted-foreground sm:col-span-1 sm:justify-self-end">
                      {entry.entryType || "Normal"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
          <div className="mt-4 text-center">
            <Link
              to="/report"
              className="text-sm font-semibold text-primary underline underline-offset-4 hover:text-[#49195b]"
            >
              View reports
            </Link>
          </div>
        </TabsContent>
        <TabsContent value="hold">
          <HoldCasesPanel />
        </TabsContent>
        <TabsContent value="ptps">
          <PTPsPanel />
        </TabsContent>
        <TabsContent value="bulk">
          <BulkCollectionEntry />
        </TabsContent>
        <TabsContent value="sensitive">
          <SensitiveCasesPanel />
        </TabsContent>
      </Tabs>

      <Dialog
        open={showSettlementPrompt}
        onOpenChange={(open) => {
          setShowSettlementPrompt(open);
          if (!open) setSettlementStep("ask");
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl text-center leading-snug">
              क्या यह Settlement या Foreclosure है?
            </DialogTitle>
            <DialogDescription className="text-center text-sm pt-1">
              {settlementStep === "ask"
                ? "कृपया पुष्टि करें कि यह पेमेंट Settlement या Foreclosure है या सामान्य पेमेंट।"
                : "कृपया विकल्प चुनें:"}
            </DialogDescription>
          </DialogHeader>

          {settlementStep === "ask" ? (
            <div className="grid grid-cols-2 gap-3 pt-2">
              <Button
                type="button"
                variant="outline"
                className="h-14 text-lg font-semibold"
                onClick={handleSettlementNo}
              >
                No
              </Button>
              <Button
                type="button"
                className="h-14 text-lg font-semibold"
                onClick={() => setSettlementStep("choose")}
              >
                Yes
              </Button>
            </div>
          ) : (
            <div className="space-y-3 pt-2">
              <div className="grid grid-cols-1 gap-2.5">
                <Button
                  type="button"
                  className="h-14 text-lg font-semibold"
                  onClick={() => handleSettlementChoice("Settlement")}
                >
                  Settlement
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-14 text-lg font-semibold border-primary/40 hover:bg-primary/10"
                  onClick={() => handleSettlementChoice("Foreclosure")}
                >
                  Foreclosure
                </Button>
              </div>
              <Button
                type="button"
                variant="ghost"
                className="h-10 w-full text-sm text-muted-foreground"
                onClick={() => setSettlementStep("ask")}
              >
                ← वापस जाएं (Back)
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-xl">Confirm entry</DialogTitle>
            <DialogDescription>Please check the details before saving.</DialogDescription>
          </DialogHeader>
          {conflicts.length > 0 && (
            <p className="rounded-lg border-2 border-red-500 bg-red-50 p-3 text-sm font-bold text-red-700">
              PAYMENT CONFLICT: This Loan ID already has the same payment amount entered by{" "}
              {conflicts.map((c) => c.executive).join(", ")}.
            </p>
          )}
          {conflicts.length === 0 && duplicates.length > 0 && (
            <p className="rounded-lg border-2 border-amber-500 bg-amber-50 p-3 text-sm font-bold text-amber-800">
              Warning: This payment is already entered for this Loan ID with the same amount.
            </p>
          )}
          <dl className="space-y-2 text-base">
            <Row k="Executive" v={executive} />
            <Row k="Loan ID" v={loanId} />
            <Row k="Amount" v={formatAmount(amountNum || 0)} />
            <Row k={isPrevious ? "Original Payment Date" : "Payment Date"} v={paymentDate} />
            <Row k="Entry Date" v={today} />
            <Row k="Entry Time" v={time} />
            <Row k="Entry Type" v={isPrevious ? "Previous Paid File" : "Normal"} />
            <Row k="Settlement / Foreclosure" v={settlementType} />
            <Row k="Receipt Images" v={`${receipts.length} uploaded`} />
            {receiptLink === "" && <Row k="Remark" v={remark.trim()} />}
          </dl>

          {isPrevious && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              I confirm that this payment actually belongs to the selected previous payment date and
              is being entered today because it was received in a later paid file.
            </p>
          )}
          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              variant="outline"
              className="h-12 text-base"
              onClick={() => setShowConfirm(false)}
            >
              Cancel / Edit
            </Button>
            <Button className="h-12 text-base" onClick={doSave} disabled={saving}>
              {saving ? "Saving..." : "Confirm"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {receipt && (
        <div className="mt-8">
          <div ref={receiptRef} id="receipt-print" className="rounded-xl border p-5">
            <h2 className="text-xl font-bold">Mahavtaar Daily Collection</h2>
            <p className="text-base text-muted-foreground">Payment Receipt</p>
            <dl className="mt-4 space-y-2 text-base">
              <Row k="Executive Name" v={receipt.executive} />
              <Row k="Loan ID" v={receipt.loanId} />
              <Row k="Amount" v={formatAmount(receipt.amount)} />
              <Row k="Payment Date" v={receipt.date} />
              <Row k="Entry Date" v={receipt.entryDate} />
              <Row k="Entry Time" v={receipt.time} />
              <Row k="Entry Type" v={receipt.entryType} />
              <Row
                k="Settlement / Foreclosure"
                v={receipt.settlementType || (receipt.settlement ? "Settlement" : "No")}
              />
              <Row k="Status" v="Confirmed" />
            </dl>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 print:hidden">
            <Button variant="outline" className="h-12 text-base" onClick={() => window.print()}>
              Print
            </Button>
            <Button className="h-12 text-base" onClick={downloadPdf}>
              Download PDF
            </Button>
          </div>
        </div>
      )}
    </main>
  );
}


type BulkPreviewRow = {
  lineNumber: number;
  raw: string;
  loanId: string;
  amount: number;
  loanError: string;
  amountError: string;
};

function BulkCollectionEntry() {
  const [rawInput, setRawInput] = useState("");
  const [confirmDuplicates, setConfirmDuplicates] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const loadSession = useServerFn(getCurrentSession);
  const save = useServerFn(saveCollection);
  const fetchCollections = useServerFn(getCollections);
  const qc = useQueryClient();
  const { data: session, isLoading: sessionLoading } = useQuery({
    queryKey: ["auth-session"],
    queryFn: () => loadSession(),
    staleTime: 30_000,
  });
  const { data: existing = [], isLoading: collectionsLoading } = useQuery({
    queryKey: ["collections"],
    queryFn: async () => {
      const rows = await fetchCollections();
      return Array.isArray(rows) ? rows : [];
    },
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const parsedRows = useMemo(() => {
    return rawInput.split(/\r?\n/).flatMap((raw, index): BulkPreviewRow[] => {
      if (!raw.trim()) return [];
      const parts = raw.includes("\t") ? raw.split("\t") : raw.trim().split(/\s+/);
      const loanId = String(parts[0] ?? "").trim().replace(/^['\u0060\u2018\u2019]+/, "");
      const amountText = String(parts[1] ?? "").replace(/[₹,\s]/g, "");
      const amount = Number(amountText);
      let loanError = "";
      let amountError = "";

      if (parts.length !== 2) {
        if (!loanId) loanError = "Loan Number is required";
        else loanError = "Expected exactly two columns";
        amountError = "Expected a valid Amount column";
      } else {
        if (!loanId) loanError = "Loan Number is required";
        else if (loanId.length > 60) loanError = "Maximum 60 characters";
        if (!amountText || !Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
          amountError = "Amount must be greater than ₹0 and at most ₹10 crore";
        }
      }

      return [{ lineNumber: index + 1, raw, loanId, amount, loanError, amountError }];
    });
  }, [rawInput]);

  const duplicateKeys = useMemo(() => {
    const counts = new Map<string, number>();
    const duplicates = new Set<string>();
    for (const row of parsedRows) {
      if (row.loanError || row.amountError) continue;
      const key = row.loanId.trim().toUpperCase() + "|" + row.amount;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, count] of counts) {
      if (count > 1) duplicates.add(key);
    }
    for (const row of parsedRows) {
      if (row.loanError || row.amountError) continue;
      const key = row.loanId.trim().toUpperCase() + "|" + row.amount;
      const existsToday = (existing as { loanId?: string; amount?: number; date?: string }[]).some(
        (entry) =>
          String(entry.loanId ?? "").trim().toUpperCase() === row.loanId.trim().toUpperCase() &&
          Number(entry.amount) === row.amount &&
          String(entry.date ?? "").slice(0, 10) === todayISO(),
      );
      if (existsToday) duplicates.add(key);
    }
    return duplicates;
  }, [parsedRows, existing]);

  const invalidCount = parsedRows.filter((row) => row.loanError || row.amountError).length;
  const duplicateCount = parsedRows.filter((row) =>
    duplicateKeys.has(row.loanId.trim().toUpperCase() + "|" + row.amount),
  ).length;
  const validCount = parsedRows.length - invalidCount;

  async function submitBulk() {
    if (
      session?.role !== "Executive" ||
      parsedRows.length === 0 ||
      invalidCount > 0 ||
      (duplicateCount > 0 && !confirmDuplicates) ||
      saving
    ) return;

    setSaving(true);
    setSavedCount(0);
    let completed = 0;
    try {
      for (let i = 0; i < parsedRows.length; i++) {
        const row = parsedRows[i]!;
        try {
          await save({
            data: {
              executive: session.name,
              loanId: row.loanId,
              amount: row.amount,
              date: todayISO(),
              time: nowTime(),
              entryDate: todayISO(),
              entryType: "Normal",
              settlement: false,
              settlementType: "No",
              receiptLinks: [],
              remark: "",
              allowDuplicate: true,
            } as never,
          });
          completed++;
          setSavedCount(completed);
        } catch (error) {
          const remaining = rawInput.split(/\r?\n/).slice(row.lineNumber - 1).join("\n");
          setRawInput(remaining);
          setConfirmDuplicates(false);
          throw new Error(
            "Saved " + completed + " of " + parsedRows.length +
            " payments. Remaining rows were kept in the box. " +
            (error instanceof Error ? error.message : "Save failed."),
          );
        }
      }
      toast.success(completed + " payment entries saved successfully");
      setRawInput("");
      setConfirmDuplicates(false);
      await qc.invalidateQueries({ queryKey: ["collections"] });
      await qc.invalidateQueries({ queryKey: ["report-bundle"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Bulk save failed", { duration: 10000 });
    } finally {
      setSaving(false);
    }
  }

  if (sessionLoading) return <div className="mt-4 rounded-xl border bg-card p-6 text-sm text-muted-foreground">Loading account...</div>;
  if (session?.role !== "Executive") {
    return (
      <div className="mt-4 rounded-xl border bg-card p-6 text-sm text-muted-foreground">
        Bulk entry is currently available to Executive accounts. Admin users can continue using the regular collection entry form.
      </div>
    );
  }

  return (
    <section className="mt-4 space-y-4 rounded-xl border border-border bg-card p-4 shadow-sm sm:p-6">
      <div>
        <h2 className="text-lg font-bold text-[#28145e]">Bulk Collection Entry</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Paste two columns copied from Excel: Loan Number and Amount. Executive and today's date are filled automatically.
        </p>
      </div>
      <div className="grid gap-3 rounded-lg bg-muted/40 p-3 text-sm sm:grid-cols-2">
        <div><span className="text-muted-foreground">Logged-in Executive</span><p className="font-semibold">{session.name}</p></div>
        <div><span className="text-muted-foreground">Payment Date (India)</span><p className="font-semibold">{todayISO()}</p></div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="bulk-collection-input">Paste Loan Number and Amount</Label>
        <Textarea
          id="bulk-collection-input"
          value={rawInput}
          onChange={(event) => { setRawInput(event.target.value); setConfirmDuplicates(false); }}
          placeholder={"Loan Number    Amount\nLN100001       2500\nLN100002       1500\nLN100001       1000"}
          className="min-h-40 font-mono text-sm"
          disabled={saving}
        />
        <p className="text-xs text-muted-foreground">
          One payment per line. Excel tab-separated paste is supported; spaces between the two columns also work. Amounts may include ₹ or commas.
        </p>
      </div>
      {parsedRows.length > 0 && (
        <>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg border p-3"><p className="text-xl font-bold">{parsedRows.length}</p><p className="text-xs text-muted-foreground">Rows</p></div>
            <div className="rounded-lg border p-3"><p className="text-xl font-bold text-emerald-700">{validCount}</p><p className="text-xs text-muted-foreground">Valid</p></div>
            <div className="rounded-lg border p-3"><p className="text-xl font-bold text-destructive">{invalidCount}</p><p className="text-xs text-muted-foreground">Invalid</p></div>
          </div>
          <div className="max-h-80 overflow-auto rounded-lg border">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-muted">
                <tr>
                  <th className="p-2">#</th>
                  <th className="p-2">Loan Number</th>
                  <th className="p-2 text-right">Amount</th>
                  <th className="p-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {parsedRows.map((row) => {
                  const key = row.loanId.trim().toUpperCase() + "|" + row.amount;
                  const duplicate = !row.loanError && !row.amountError && duplicateKeys.has(key);
                  return (
                    <tr key={row.lineNumber} className={duplicate ? "border-t bg-amber-50" : "border-t"}>
                      <td className="p-2 align-top text-muted-foreground">{row.lineNumber}</td>
                      <td className="min-w-36 p-2 align-top">
                        <div className={row.loanError ? "rounded-md border border-red-500 bg-red-50 p-2 text-red-900" : "rounded-md border border-transparent p-2 font-mono"}>
                          {row.loanId || "—"}
                        </div>
                        {row.loanError && <p className="mt-1 px-2 text-xs font-medium text-red-700">{row.loanError}</p>}
                      </td>
                      <td className="min-w-28 p-2 text-right align-top tabular-nums">
                        <div className={row.amountError ? "rounded-md border border-red-500 bg-red-50 p-2 text-red-900" : "rounded-md border border-transparent p-2"}>
                          {row.amountError ? (String(row.raw.split(/\t|\s+/)[1] ?? "").trim() || "—") : formatAmount(row.amount)}
                        </div>
                        {row.amountError && <p className="mt-1 px-1 text-left text-xs font-medium text-red-700">{row.amountError}</p>}
                      </td>
                      <td className="p-2 align-top">
                        {row.loanError || row.amountError
                          ? <span className="font-medium text-red-700">Invalid field</span>
                          : duplicate
                            ? <span className="font-medium text-amber-800">Possible duplicate</span>
                            : <span className="font-medium text-emerald-700">Ready</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {duplicateCount > 0 && (
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <Checkbox checked={confirmDuplicates} onCheckedChange={(value) => setConfirmDuplicates(value === true)} className="mt-0.5" />
          <span>
            {duplicateCount} row(s) have the same Loan Number and Amount in this batch or today's entries. I checked them and confirm these are legitimate separate payments.
          </span>
        </label>
      )}
      {saving && <p className="text-sm font-medium text-primary">Saving {savedCount} of {parsedRows.length} entries…</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => { setRawInput(""); setConfirmDuplicates(false); }} disabled={saving || !rawInput}>Clear</Button>
      </div>
      <div className="border-t pt-4">
        <Button type="button" className="w-full sm:w-auto" onClick={submitBulk} disabled={saving || collectionsLoading || parsedRows.length === 0 || invalidCount > 0 || (duplicateCount > 0 && !confirmDuplicates)}>
          {saving ? "Saving..." : "Confirm & Save " + parsedRows.length + " Payments"}
        </Button>
        {invalidCount > 0 && <p className="mt-2 text-xs font-medium text-red-700">Fix the highlighted fields before confirming. Valid rows are not marked invalid.</p>}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        Each row is saved as a separate Normal payment. Multiple payments for the same loan on the same day are allowed. Only identical Loan Number + Amount rows are flagged for confirmation. If a save fails part-way through, already-saved rows are removed from the paste box so they are not submitted again.
      </p>
    </section>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-4 border-b pb-1">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="font-semibold">{v}</dd>
    </div>
  );
}
