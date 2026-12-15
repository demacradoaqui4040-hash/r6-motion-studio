import { AlertTriangle, Download, RotateCcw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import type { RigClip } from "../../shared/types.js";

interface Props {
  children: ReactNode;
  scopeLabel?: string;
  getBackupClip?: () => RigClip;
}

interface State {
  hasError: boolean;
  message: string;
}

export class StudioErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || "Unexpected rendering or WebGL error.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[anim-studio] ErrorBoundary(${this.props.scopeLabel ?? "App"}):`, error, info);
  }

  private downloadBackup = () => {
    const clip = this.props.getBackupClip?.();
    if (!clip) return;
    const blob = new Blob([JSON.stringify(clip, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${clip.name || "emergency-backup"}.moonanim.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#121316] p-6">
        <div className="max-w-md w-full rounded-2xl bg-[#181A20] border border-[#FF453A]/35 p-5 shadow-2xl space-y-3">
          <div className="flex items-center gap-2.5 text-[#FF6961]">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <h2 className="font-display text-sm font-semibold text-[#ECEEF2]">
              Error en {this.props.scopeLabel ?? "R6 Motion Studio"}
            </h2>
          </div>
          <p className="text-xs text-[#A4AAB8] font-mono-tabular break-words bg-[#101115] rounded-lg p-2.5 border border-white/[0.06]">
            {this.state.message}
          </p>
          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: "" })}
              className="h-8 px-3 rounded-lg bg-[#E5484D] hover:bg-[#EB5B60] text-white text-xs font-medium flex items-center gap-1.5 studio-spring-fast"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reintentar</span>
            </button>
            {this.props.getBackupClip && (
              <button
                type="button"
                onClick={this.downloadBackup}
                className="h-8 px-3 rounded-lg bg-white/[0.08] hover:bg-white/[0.14] text-[#ECEEF2] text-xs font-medium flex items-center gap-1.5 studio-spring-fast"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar Backup JSON</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
