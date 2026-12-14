import { useWorkspace } from "@getpaseo/plugin/client";
import type { BuiltinFilePanelProps } from "./panels";
import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FileHtmlPreview } from "./html-preview";
import { FilePanelLoading } from "./loading";
import { FileMarkdownPreview } from "./markdown-preview";
import { ArchivePanel } from "./preview/archive/archive-panel";
import { AudioPanel } from "./preview/audio/audio-panel";
import { DelimitedTablePreview } from "./preview/delimited/table-preview";
import { FontPanel } from "./preview/font/font-panel";
import { ImagePreview } from "./preview/image/image-preview";
import { TEXT_DOCUMENT_PREVIEW_MAX_BYTES } from "./preview/limits";
import { MermaidFilePreview } from "./preview/mermaid/mermaid-preview";
import { NotebookPreview } from "./preview/notebook/notebook-preview";
import { usePreviewReadCap } from "./preview/read-cap";
import { PdfFilePanel } from "./preview/pdf/pdf-panel";
import { RtfPreview } from "./preview/rtf/rtf-preview";
import { OdpFilePanel } from "./preview/open-document/odp-panel";
import { EpubFilePanel } from "./preview/epub/epub-panel";
import { OdsFilePanel } from "./preview/open-document/ods-panel";
import { OdtFilePanel } from "./preview/open-document/odt-panel";
import { DocxFilePanel } from "./preview/office/docx-panel";
import { useFilePreviewDownload } from "./preview/use-file-preview-download";
import { SqliteFilePanel } from "./preview/sqlite/sqlite-panel";
import { PptxFilePanel } from "./preview/office/pptx-panel";
import { XlsxFilePanel } from "./preview/office/xlsx-panel";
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

/** Notebook: the text file panel with the saved notebook as its Preview on web; Source on native and GPUI. */
function NotebookPanel(props: BuiltinFilePanelProps) {
  const cap = usePreviewReadCap(props.file, TEXT_DOCUMENT_PREVIEW_MAX_BYTES, props.host.id);
  return (
    <TextFilePanel
      {...props}
      preview={NotebookPreview}
      readCap={NotebookPreview ? cap : undefined}
    />
  );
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

/** Image: the zoomable viewer; a file that does not draw shows its failure with Download. */
function ImagePanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  return <ImagePreview file={file} hostId={host.id} onDownload={download} />;
}

const components = {
  "builtin:markdown": MarkdownPanel,
  "builtin:html": HtmlPanel,
  "builtin:image": ImagePanel,
  "builtin:image-by-extension": ImagePanel,
  "builtin:pdf": PdfFilePanel,
  "builtin:docx": DocxFilePanel,
  "builtin:odt": OdtFilePanel,
  "builtin:ods": OdsFilePanel,
  "builtin:pptx": PptxFilePanel,
  "builtin:odp": OdpFilePanel,
  "builtin:xlsx": XlsxFilePanel,
  "builtin:epub": EpubFilePanel,
  "builtin:audio": AudioPanel,
  "builtin:video": VideoPanel,
  "builtin:rtf": RtfPanel,
  "builtin:notebook": NotebookPanel,
  "builtin:table": TablePanel,
  "builtin:font": FontPanel,
  "builtin:mermaid": MermaidPanel,
  "builtin:sqlite": SqliteFilePanel,
  "builtin:archive": ArchivePanel,
  "builtin:source": SourcePanel,
};

export function BuiltinFilePanelView({
  panel,
  ...props
}: BuiltinFilePanelProps & { panel: RenderingFilePanel | SourceFilePanel }) {
  const Component = components[panel.id];
  return <Component {...props} />;
}

const styles = StyleSheet.create(() => ({
  container: { flex: 1, minHeight: 0 },
}));
