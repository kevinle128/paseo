import { useWorkspace, useFileUrl } from "@getpaseo/plugin/client";
import type { BuiltinFilePanelProps } from "./panels";
import { useCallback, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import { useSessionStore } from "@/stores/session-store";
import { DocumentFrame } from "./document-frame";
import { FileHtmlPreview } from "./html-preview";
import { FilePanelLoading } from "./loading";
import { FileMarkdownPreview } from "./markdown-preview";
import { AudioPanel } from "./preview/audio/audio-panel";
import { DelimitedTablePreview } from "./preview/delimited/table-preview";
import { FontPanel } from "./preview/font/font-panel";
import { TEXT_DOCUMENT_PREVIEW_MAX_BYTES } from "./preview/limits";
import { MermaidFilePreview } from "./preview/mermaid/mermaid-preview";
import { usePreviewReadCap } from "./preview/read-cap";
import { RtfPreview } from "./preview/rtf/rtf-preview";
import { OdtFilePanel } from "./preview/open-document/odt-panel";
import { DocxFilePanel } from "./preview/office/docx-panel";
import { VideoPanel } from "./preview/video/video-panel";
import { TextFilePanel, type TextFilePreviewProps } from "./source/panel";
import type { RenderingFilePanel, SourceFilePanel } from "./catalog";

/** Source: the text file panel with no Preview, for text files no other built-in panel claims. */
function SourcePanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} />;
}

/** Markdown: the text file panel with the rendered document as its Preview. */
function MarkdownPanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={MarkdownPreview} />;
}

/** Mermaid: the text file panel with the rendered diagram as its Preview where one exists. */
function MermaidPanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={MermaidFilePreview} />;
}

/** HTML: the text file panel with the sandboxed page as its Preview. */
function HtmlPanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={HtmlPreview} />;
}

/** Rich text: the text file panel with the paged document as its Preview on web; Source on native and GPUI. */
function RtfPanel(props: BuiltinFilePanelProps) {
  const cap = usePreviewReadCap(props.file, TEXT_DOCUMENT_PREVIEW_MAX_BYTES, props.host.id);
  return <TextFilePanel {...props} preview={RtfPreview} readCap={RtfPreview ? cap : undefined} />;
}

/** CSV and TSV: the text file panel with the table as its Preview. */
function TablePanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={DelimitedTablePreview} />;
}

/** Shows Loading until the rendered Markdown has laid out once; later edits keep the content. */
function MarkdownPreview({ text, params, workspaceId, host }: TextFilePreviewProps) {
  const client = useSessionStore((state) => state.sessions[host.id]?.client ?? null);
  const workspaceRoot = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const [rendered, setRendered] = useState(false);
  const handleLayout = useCallback(() => setRendered(true), []);
  return (
    <View style={styles.container}>
      <ScrollView style={styles.container} showsVerticalScrollIndicator>
        <View onLayout={handleLayout}>
          <FileMarkdownPreview
            source={text}
            filePath={params.path}
            workspaceRoot={workspaceRoot ?? ""}
            client={client}
            serverId={host.id}
          />
        </View>
      </ScrollView>
      {rendered ? null : <FilePanelLoading />}
    </View>
  );
}

/** The page owns its scrolling, so there is no ScrollView around it. */
function HtmlPreview({ text }: TextFilePreviewProps) {
  return (
    <View style={styles.container}>
      <FileHtmlPreview html={text} testID="file-html-preview" />
    </View>
  );
}

function ImagePanel({ file }: BuiltinFilePanelProps) {
  const url = useFileUrl(file);
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") return <FilePanelError message={url.error.message} />;
  return <ZoomableImage uri={url.url} testID="image-file-preview" />;
}

/** PDF: the document in a frame. The platform's viewer renders it; Android has none and says so. */
function PdfPanel({ file }: BuiltinFilePanelProps) {
  const url = useFileUrl(file);
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") return <FilePanelError message={url.error.message} />;
  return <DocumentFrame url={url.url} testID="pdf-file-preview" />;
}

function FilePanelError({ message }: { message: string }) {
  return (
    <View style={styles.centerState}>
      <Text style={styles.errorText}>{message}</Text>
    </View>
  );
}

const components = {
  "builtin:markdown": MarkdownPanel,
  "builtin:html": HtmlPanel,
  "builtin:image": ImagePanel,
  "builtin:pdf": PdfPanel,
  "builtin:docx": DocxFilePanel,
  "builtin:odt": OdtFilePanel,
  "builtin:audio": AudioPanel,
  "builtin:video": VideoPanel,
  "builtin:rtf": RtfPanel,
  "builtin:table": TablePanel,
  "builtin:font": FontPanel,
  "builtin:mermaid": MermaidPanel,
  "builtin:source": SourcePanel,
};

export function BuiltinFilePanelView({
  panel,
  ...props
}: BuiltinFilePanelProps & { panel: RenderingFilePanel | SourceFilePanel }) {
  const Component = components[panel.id];
  return <Component {...props} />;
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
