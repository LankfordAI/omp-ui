interface StatusReply {
  paired: boolean;
  connected: boolean;
  label: string;
  sharedCount: number;
}

const statusBadge = document.getElementById("status-badge")!;
const profileLabel = document.getElementById("profile-label")!;
const sharedSummary = document.getElementById("shared-summary")!;
const shareBtn = document.getElementById("share-btn") as HTMLButtonElement;
const armNativeBtn = document.getElementById("arm-native-btn") as HTMLButtonElement;
const stopBtn = document.getElementById("stop-btn") as HTMLButtonElement;
const optionsBtn = document.getElementById("options-btn") as HTMLButtonElement;

async function refreshPopup(): Promise<void> {
  const status = (await browser.runtime.sendMessage({ type: "get_status" })) as StatusReply;
  statusBadge.textContent = status.connected
    ? "Connected"
    : status.paired
      ? "Offline"
      : "Not paired";
  profileLabel.textContent = status.paired ? `Profile: ${status.label}` : "Open Pairing & Settings to connect.";
  sharedSummary.textContent =
    status.sharedCount > 0
      ? `${status.sharedCount} tab(s) currently shared with omp-ui.`
      : "No tabs shared.";
  shareBtn.disabled = !status.connected;
  armNativeBtn.disabled = !status.connected;
  stopBtn.disabled = status.sharedCount === 0;
}

stopBtn.addEventListener("click", async () => {
  await browser.runtime.sendMessage({ type: "stop_all" });
  await refreshPopup();
});

optionsBtn.addEventListener("click", () => {
  void browser.runtime.openOptionsPage();
});

void refreshPopup();
