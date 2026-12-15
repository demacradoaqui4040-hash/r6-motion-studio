import { Eye, EyeOff, History, RotateCcw, Save, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { ClipVersionMeta } from "../../shared/types.js";
import { formatRelativeTime, getStrings } from "../state/i18n.js";
import type { StudioStore } from "../state/useStudioStore.js";

interface Props {
  open: boolean;
  onClose: () => void;
  focusCheckpointInput?: boolean;
  store: StudioStore;
}

export function VersionDrawer({ open, onClose, focusCheckpointInput, store }: Props) {
  const [checkpointLabel, setCheckpointLabel] = useState("");
  const t = getStrings(store.locale);

  if (!open) return null;

  const versions = store.historyOverview?.versions ?? [];

  const kindMeta: Record<ClipVersionMeta["kind"], { text: string; cls: string }> = {
    manual: { text: t.kindManual, cls: "bg-[#D93842]/18 text-[#FF8F96]" },
    auto: { text: t.kindAuto, cls: "bg-white/[0.06] text-[#A0A4AE]" },
    restore: { text: t.kindRestore, cls: "bg-[#52C168]/18 text-[#7EE787]" },
  };

  const submitCheckpoint = async () => {
    const label = checkpointLabel.trim();
    setCheckpointLabel("");
    await store.createCheckpoint(label || undefined);
  };

  return (
    <div
      role="dialog"
      aria-label={t.snapshotsTitle}
      className="studio-panel-in fixed top-12 right-3.5 z-40 w-[336px] max-h-[calc(100vh-92px)] rounded-[14px] bg-[#18191C]/96 backdrop-blur-xl border border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.68)] flex flex-col overflow-hidden select-none"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-white/[0.08] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <History className="w-3.5 h-3.5 text-[#D93842]" />
          <span className="font-display text-[12px] font-semibold text-[#F2F3F5]">{t.snapshotsTitle}</span>
          <span className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-white/[0.06] text-[#A0A4AE]">
            {versions.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t.cancelBtn}
          className="h-6 w-6 rounded hover:bg-white/[0.08] text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center justify-center"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Save Snapshot Form */}
      <form
        className="px-3.5 py-2.5 border-b border-white/[0.07] flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          void submitCheckpoint();
        }}
      >
        <input
          autoFocus={focusCheckpointInput}
          value={checkpointLabel}
          onChange={(e) => setCheckpointLabel(e.target.value)}
          placeholder={t.snapshotPlaceholder}
          className="flex-1 h-7 px-2.5 rounded-[8px] bg-[#111214] border border-white/[0.08] text-[11px] text-[#F2F3F5] placeholder-[#6E737F] outline-none focus:border-[#D93842]"
        />
        <button
          type="submit"
          className="pro-btn-crimson h-7 px-2.5 rounded-[8px] text-[11px] font-medium text-white flex items-center gap-1 shrink-0"
        >
          <Save className="w-3 h-3" />
          <span>{t.saveSnapshotShort}</span>
        </button>
      </form>

      {/* Active Compare Ghost Banner */}
      {store.compareVersion && (
        <div className="px-3.5 py-1.5 bg-[#52C168]/14 border-b border-[#52C168]/25 flex items-center justify-between text-[11px]">
          <span className="text-[#7EE787] truncate">
            {t.comparingBanner} <strong>{store.compareVersion.label}</strong>
          </span>
          <button
            type="button"
            onClick={() => void store.toggleCompareVersion(null)}
            className="text-[10px] px-2 py-0.5 rounded bg-black/25 text-[#F2F3F5] hover:bg-black/40 shrink-0"
          >
            {t.hideLabel}
          </button>
        </div>
      )}

      {/* Timeline of Snapshots */}
      <div className="flex-1 overflow-y-auto divide-y divide-white/[0.05]">
        {versions.length === 0 ? (
          <div className="px-4 py-8 text-center text-[11px] text-[#6E737F]">
            {t.emptySnapshotsHint}
          </div>
        ) : (
          versions.map((v) => {
            const isComparing = store.compareVersion?.id === v.id;
            const badge = kindMeta[v.kind];
            return (
              <div
                key={v.id}
                className={`px-3.5 py-2.5 transition-colors ${
                  isComparing ? "bg-[#52C168]/[0.08]" : "hover:bg-white/[0.03]"
                }`}
              >
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[#F2F3F5] truncate">{v.label}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px] font-mono-tabular text-[#6E737F]">
                    <span className={`px-1.5 py-[1px] rounded font-sans text-[9px] font-medium ${badge.cls}`}>
                      {badge.text}
                    </span>
                    <span>{v.durationFrames}f / {v.keyframeCount}k</span>
                    <span>·</span>
                    <span>{formatRelativeTime(v.createdAt, store.locale)}</span>
                  </div>
                </div>

                <div className="mt-2 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void store.toggleCompareVersion(v.id)}
                    className={`h-6 px-2.5 rounded-[6px] text-[10px] font-medium flex items-center gap-1 transition-colors ${
                      isComparing
                        ? "bg-[#52C168]/22 text-[#7EE787] border border-[#52C168]/40"
                        : "bg-[#222328] hover:bg-[#2D2F36] text-[#A0A4AE] hover:text-[#F2F3F5]"
                    }`}
                  >
                    {isComparing ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{isComparing ? t.comparingBtn : t.compareBtn}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void store.restoreVersion(v.id)}
                    className="h-6 px-2.5 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] font-medium text-[#F2F3F5] flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>{t.restoreBtn}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void store.deleteVersion(v.id)}
                    title={t.deleteSnapshotTitle}
                    aria-label={t.deleteSnapshotTitle}
                    className="ml-auto h-6 w-6 rounded-[6px] hover:bg-[#D93842]/20 text-[#6E737F] hover:text-[#FF8F96] flex items-center justify-center"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
