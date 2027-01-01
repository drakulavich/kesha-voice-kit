import {
  Action,
  ActionPanel,
  Alert,
  confirmAlert,
  Detail,
  Icon,
  List,
  LocalStorage,
  openExtensionPreferences,
} from "@raycast/api";
import type { LaunchProps } from "@raycast/api";
import { useEffect, useState } from "react";
import type { DictationError } from "./lib/dictation-types";
import { deleteTranscripts, listTranscripts, search } from "./lib/history";
import type { Transcript } from "./lib/history";

export default function Command({
  launchContext,
}: LaunchProps<{ launchContext?: { error?: DictationError } }>) {
  return launchContext?.error ? (
    <ErrorView error={launchContext.error} />
  ) : (
    <History />
  );
}

function ErrorView({ error }: { error: DictationError }) {
  const body = error.hint ? `${error.message}\n\n${error.hint}` : error.message;
  return (
    <Detail
      markdown={`# Error\n\n${body}`}
      actions={
        <ActionPanel>
          <Action.CopyToClipboard title="Copy Error" content={body} />
          <Action
            title="Open Extension Preferences"
            icon={Icon.Gear}
            onAction={openExtensionPreferences}
          />
          <Action.OpenInBrowser
            title="Open Setup Guide"
            icon={Icon.QuestionMarkCircle}
            url="https://github.com/drakulavich/kesha-voice-kit/tree/main/raycast"
          />
        </ActionPanel>
      }
    />
  );
}

function History() {
  const [transcripts, setTranscripts] = useState<Transcript[]>();
  const [query, setQuery] = useState("");
  const reload = async () =>
    setTranscripts(await listTranscripts(LocalStorage));
  useEffect(() => {
    void reload();
  }, []);

  const remove = async (removed: Transcript[]) => {
    await deleteTranscripts(LocalStorage, removed);
    await reload();
  };
  const removeAll = async () => {
    const confirmed = await confirmAlert({
      title: "Delete all transcripts?",
      message: "They are stored only on this Mac and cannot be restored.",
      primaryAction: {
        title: "Delete All",
        style: Alert.ActionStyle.Destructive,
      },
    });
    if (confirmed) await remove(transcripts ?? []);
  };

  const found = transcripts?.flatMap((transcript) => {
    const shown = search(transcript.text, query);
    return shown ? [{ transcript, ...shown }] : [];
  });

  return (
    <List
      isLoading={!transcripts}
      isShowingDetail={!!found?.length}
      onSearchTextChange={setQuery}
      searchBarPlaceholder="Search transcripts"
    >
      <List.EmptyView
        icon={Icon.Microphone}
        title={query ? "Nothing found" : "No transcripts"}
        description={
          query
            ? undefined
            : "Run Dictate from Raycast, or give it a hotkey, and speak."
        }
      />
      {found?.map(({ transcript, title, markdown }) => (
        <List.Item
          key={transcript.key}
          title={title}
          detail={
            <List.Item.Detail
              markdown={markdown}
              metadata={
                <List.Item.Detail.Metadata>
                  <List.Item.Detail.Metadata.Label
                    title="Dictated"
                    text={transcript.dictatedAt.toLocaleString()}
                  />
                </List.Item.Detail.Metadata>
              }
            />
          }
          actions={
            <ActionPanel>
              <Action.Paste content={transcript.text} />
              <Action.CopyToClipboard content={transcript.text} />
              <Action
                title="Delete"
                icon={Icon.Trash}
                style={Action.Style.Destructive}
                shortcut={{ modifiers: ["ctrl"], key: "x" }}
                onAction={() => remove([transcript])}
              />
              <Action
                title="Delete All"
                icon={Icon.Trash}
                style={Action.Style.Destructive}
                shortcut={{ modifiers: ["ctrl", "shift"], key: "x" }}
                onAction={removeAll}
              />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
