import "@openuidev/react-ui/layered/styles/index.css";
import {
  Component,
  useCallback,
  useId,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  BuiltinActionType,
  Renderer,
  type ActionEvent,
  type OpenUIError,
} from "@openuidev/react-lang";
import { ThemeProvider } from "@openuidev/react-ui";
import { cn } from "../lib/cn";
import { ompUiOpenUiLibrary, OpenUiNoticeContext } from "../lib/openui-library";
import { openOpenUiExternalUrl } from "../lib/openui-sanitize";
import { buildOpenUiTheme } from "../lib/openui-theme";
import { IS_ELECTRON } from "../lib/platform";
import { useTheme } from "../lib/themes";
import { useTabMachine } from "./MarkdownMachineContext";

export type OpenUiToolProvider = Record<string, (args: Record<string, unknown>) => Promise<unknown>>;

export interface OpenUiSurfaceProps {
  response: string;
  isStreaming: boolean;
  initialState?: Record<string, unknown>;
  onStateUpdate?: (state: Record<string, unknown>) => void;
  toolProvider?: OpenUiToolProvider | null;
  onContinueConversation?: (event: ActionEvent) => void;
  onNotice?: (message: string) => void;
  onRuntimeErrors?: (errors: OpenUIError[]) => void;
}

interface BoundaryProps {
  resetKey: string;
  children: ReactNode;
}

interface BoundaryState {
  error: Error | null;
}

class OpenUiErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: BoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(): void {
    // Contained within this card; never propagate to the transcript root.
  }

  render(): ReactNode {
    if (this.state.error !== null) {
      return (
        <div
          role="alert"
          className="rounded-md border border-rose/40 bg-rose/10 px-3 py-2 text-xs text-rose"
        >
          Unable to render interactive card: {this.state.error.message || "Unexpected render error."}
        </div>
      );
    }
    return this.props.children;
  }
}

export function OpenUiSurface({
  response,
  isStreaming,
  initialState,
  onStateUpdate,
  toolProvider = null,
  onContinueConversation,
  onNotice,
  onRuntimeErrors,
}: OpenUiSurfaceProps) {
  const rawId = useId();
  const scopeClass = `omp-openui-scope-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const theme = useTheme();
  const machine = useTabMachine();
  const [runtimeErrors, setRuntimeErrors] = useState<OpenUIError[]>([]);

  const { mode, tokens } = useMemo(() => buildOpenUiTheme(theme), [theme]);

  const handleNotice = useCallback(
    (message: string) => {
      onNotice?.(message);
    },
    [onNotice],
  );

  const handleCaptureClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLAnchorElement>("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (href === null) return;
      event.preventDefault();
      event.stopPropagation();
      openOpenUiExternalUrl(href, {
        machine,
        isElectron: IS_ELECTRON,
        onNotice: handleNotice,
      });
    },
    [machine, handleNotice],
  );

  const handleAction = useCallback(
    (event: ActionEvent) => {
      if (event.type === BuiltinActionType.ContinueConversation) {
        onContinueConversation?.(event);
        return;
      }
      if (event.type === BuiltinActionType.OpenUrl) {
        const url = typeof event.params?.url === "string" ? event.params.url : "";
        openOpenUiExternalUrl(url, {
          machine,
          isElectron: IS_ELECTRON,
          onNotice: handleNotice,
        });
      }
    },
    [onContinueConversation, machine, handleNotice],
  );

  const handleErrors = useCallback(
    (errors: OpenUIError[]) => {
      const serious = errors.filter((err) => err.severity !== "warning");
      setRuntimeErrors(serious);
      onRuntimeErrors?.(serious);
    },
    [onRuntimeErrors],
  );

  return (
    <OpenUiErrorBoundary resetKey={response}>
      <OpenUiNoticeContext.Provider value={handleNotice}>
        <div
          data-selectable
          data-openui-scope={scopeClass}
          className={cn("omp-openui-scope", scopeClass)}
          onClickCapture={handleCaptureClick}
        >
          <ThemeProvider mode={mode} lightTheme={tokens} darkTheme={tokens} cssSelector={`.${scopeClass}`}>
            <Renderer
              response={response}
              library={ompUiOpenUiLibrary}
              isStreaming={isStreaming}
              initialState={initialState}
              onStateUpdate={onStateUpdate}
              toolProvider={toolProvider}
              publishObservability={false}
              onAction={handleAction}
              onError={handleErrors}
            />
          </ThemeProvider>
          {!isStreaming && runtimeErrors.length > 0 && (
            <div
              role="alert"
              className="mt-2 rounded-md border border-rose/40 bg-rose/10 px-3 py-1.5 text-xs text-rose"
            >
              {runtimeErrors.map((err, idx) => (
                <div key={`${err.code ?? "err"}-${idx}`}>{err.message}</div>
              ))}
            </div>
          )}
        </div>
      </OpenUiNoticeContext.Provider>
    </OpenUiErrorBoundary>
  );
}

export default OpenUiSurface;
