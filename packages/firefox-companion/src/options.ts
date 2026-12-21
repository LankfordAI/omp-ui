const consentCheck = document.getElementById("consent-check") as HTMLInputElement;
const pairStatus = document.getElementById("pair-status")!;
const profileName = document.getElementById("profile-name") as HTMLInputElement;
const inviteCode = document.getElementById("invite-code") as HTMLTextAreaElement;
const pairBtn = document.getElementById("pair-btn") as HTMLButtonElement;
const unpairBtn = document.getElementById("unpair-btn") as HTMLButtonElement;
const verifyBox = document.getElementById("verify-box")!;
const verifyCode = document.getElementById("verify-code")!;
const confirmBtn = document.getElementById("confirm-btn") as HTMLButtonElement;
const messageEl = document.getElementById("message")!;

async function refreshOptions(): Promise<void> {
  const status = (await browser.runtime.sendMessage({ type: "get_status" })) as {
    paired: boolean;
    connected: boolean;
    label: string;
    consented: boolean;
    pendingVerification: string | null;
  };
  consentCheck.checked = status.consented;
  pairStatus.textContent = status.paired
    ? `Paired as "${status.label}" (${status.connected ? "Connected" : "Offline"}).`
    : "Not paired.";
  unpairBtn.disabled = !status.paired;
  if (status.pendingVerification) {
    verifyCode.textContent = status.pendingVerification;
    verifyBox.classList.remove("hidden");
  } else {
    verifyBox.classList.add("hidden");
  }
}

pairBtn.addEventListener("click", async () => {
  if (!consentCheck.checked) {
    messageEl.textContent = "Please review and accept the consent checkbox first.";
    return;
  }
  messageEl.textContent = "Connecting to omp-ui...";
  const res = (await browser.runtime.sendMessage({
    type: "start_pairing",
    code: inviteCode.value,
    label: profileName.value,
  })) as { ok: boolean; verificationHex?: string; error?: string };
  if (!res.ok) {
    messageEl.textContent = res.error ?? "Pairing failed.";
    return;
  }
  inviteCode.value = "";
  verifyCode.textContent = res.verificationHex ?? "";
  verifyBox.classList.remove("hidden");
  messageEl.textContent = "Verify the code matches omp-ui, then click Confirm match.";
});

confirmBtn.addEventListener("click", async () => {
  const res = (await browser.runtime.sendMessage({ type: "confirm_pairing" })) as {
    ok: boolean;
    error?: string;
  };
  if (!res.ok) {
    messageEl.textContent = res.error ?? "Confirmation failed.";
    return;
  }
  messageEl.textContent = "Confirmed. Waiting for omp-ui to finalize pairing...";
  setTimeout(() => void refreshOptions(), 500);
});

unpairBtn.addEventListener("click", async () => {
  await browser.runtime.sendMessage({ type: "unpair" });
  messageEl.textContent = "Profile unpaired.";
  await refreshOptions();
});

void refreshOptions();
