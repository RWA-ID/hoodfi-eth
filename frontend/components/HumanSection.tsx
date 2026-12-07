"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAccount, useSwitchChain, useWaitForTransactionReceipt } from "wagmi";
import type { HumanProof, SelfNetwork } from "@hoodfi/sdk";
import { useWriteContractCompat } from "@/lib/useWriteContractCompat";
import { robinhoodChain } from "@/lib/chains";
import { L2_REGISTRY_ADDRESS, registryAbi } from "@/lib/contracts";
import { walletErrorMessage } from "@/lib/errors";
import { track } from "@/lib/analytics";
import {
  APP_STORE,
  GOOGLE_PLAY,
  SELF_DOCS,
  type SelfSession,
  checkHuman,
  isTestnet,
  selfRegistrationStatus,
  startSelfRegistration,
} from "@/lib/self";
import type { OwnedName } from "./useMyNames";

/** Mirrors @hoodfi/sdk's AGENT_LINK_VALUE; kept literal so the SDK stays off the first load. */
const LINK_VALUE = "1";

type Check = { status: "checking" } | { status: "done"; proof: HumanProof } | { status: "error"; message: string };

const FAILURE: Record<string, string> = {
  "owner-mismatch": "that agent belongs to another wallet, not this name's owner.",
  "agent-not-found": "that agent no longer exists.",
  "no-human-proof": "that agent has no proof of human.",
  "proof-expired": "its proof has expired. Refresh it in the Self app, then check again.",
};

function fmtDate(unix: bigint | null): string | null {
  if (!unix) return null;
  return new Date(Number(unix) * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/** Self's logomark: black on paper, the white "reverse" variant on an ink button. */
function SelfLogo({ size = 18, reverse = false }: { size?: number; reverse?: boolean }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={reverse ? "/brands/self-logomark-reverse.svg" : "/brands/self-logomark.svg"}
      alt=""
      width={size}
      height={size}
      className="flex-none"
    />
  );
}

/**
 * Proof of human: link this name to a Self Agent ID.
 *
 * The owner scans their passport in the Self app, Self mints a soulbound agent to this
 * wallet on Celo (Self pays), and one setText on Robinhood Chain links the name to it.
 * The badge is decided by @hoodfi/sdk's live check, never by Self's API: the agent must
 * belong to the name's current owner, so a sold name loses it.
 *
 * `?self=testnet` switches to Self's testnet (mock passports), read after mount because
 * this page is a static export.
 */
export function HumanSection({ name, autoOpen = false }: { name: OwnedName; autoOpen?: boolean }) {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync, data: txHash, isPending, error } = useWriteContractCompat();
  const receipt = useWaitForTransactionReceipt({ hash: txHash, chainId: robinhoodChain.id });

  const [network, setNetwork] = useState<SelfNetwork>("celo");
  const [open, setOpen] = useState(autoOpen);
  const cardRef = useRef<HTMLDivElement>(null);
  // Arriving with ?verify=1 (mint success card, partner widget): this card is why they came.
  useEffect(() => {
    if (!autoOpen) return;
    const t = setTimeout(() => cardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 300);
    return () => clearTimeout(t);
  }, [autoOpen]);
  const [check, setCheck] = useState<Check>({ status: "checking" });
  const [session, setSession] = useState<SelfSession | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [newAgent, setNewAgent] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastAction, setLastAction] = useState<"link" | "unlink" | null>(null);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("self") === "testnet") setNetwork("celo-sepolia");
  }, []);
  const test = isTestnet(network);

  const recheck = useCallback(async (signal?: { cancelled: boolean }) => {
    setCheck({ status: "checking" });
    try {
      const proof = await checkHuman(name.name, network);
      if (!signal?.cancelled) setCheck({ status: "done", proof });
    } catch (e) {
      if (!signal?.cancelled) setCheck({ status: "error", message: (e as Error).message });
    }
  }, [name.name, network]);

  useEffect(() => {
    const signal = { cancelled: false };
    setSession(null);
    setNewAgent(null);
    setStage(null);
    void recheck(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [recheck]);

  // Poll the passport session until Self has minted the agent. The token rotates each poll.
  useEffect(() => {
    if (!session) return;
    let live = true;
    let token = session.sessionToken;
    let timer: ReturnType<typeof setTimeout>;
    const expiresAt = session.expiresAt ? Date.parse(session.expiresAt) : NaN;
    const tick = async () => {
      if (Number.isFinite(expiresAt) && Date.now() > expiresAt) {
        setActionError("The QR code expired before the Self app finished. Start again for a new one.");
        setSession(null);
        return;
      }
      try {
        const s = await selfRegistrationStatus(token);
        if (!live) return;
        token = s.sessionToken ?? token;
        setStage(s.stage);
        if (s.stage === "completed" && s.agentId !== undefined) {
          track("human_verify_completed", { testnet: test });
          setNewAgent(String(s.agentId));
          setSession(null);
          return;
        }
        if (s.stage === "expired" || s.stage === "failed") {
          setActionError(
            s.stage === "expired"
              ? "The QR code expired before the Self app finished. Start again."
              : "Self couldn't complete the verification. Start again, or check the Self app."
          );
          setSession(null);
          return;
        }
      } catch (e) {
        if (live) setActionError((e as Error).message);
      }
      if (live) timer = setTimeout(tick, 4000);
    };
    timer = setTimeout(tick, 4000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [session, test]);

  // A receipt resolves for a reverted transaction too: success is the status.
  const confirmed = receipt.data?.status === "success";
  const reverted = receipt.data?.status === "reverted";
  useEffect(() => {
    if (!confirmed) return;
    if (lastAction === "link") {
      track("human_linked", { testnet: test });
      setNewAgent(null);
    }
    if (lastAction === "unlink") track("human_unlinked", { testnet: test });
    void recheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmed]);

  if (!address || !L2_REGISTRY_ADDRESS) return null;
  const busy = submitting || isPending || receipt.isLoading;

  async function writeLink(agentId: string, remove: boolean) {
    if (!L2_REGISTRY_ADDRESS) return;
    setActionError(null);
    setSubmitting(true);
    setLastAction(remove ? "unlink" : "link");
    try {
      const { selfAgentLinkKey } = await import("@hoodfi/sdk");
      if (chainId !== robinhoodChain.id) await switchChainAsync({ chainId: robinhoodChain.id });
      await writeContractAsync({
        address: L2_REGISTRY_ADDRESS,
        abi: registryAbi,
        functionName: "setText",
        args: [name.node, selfAgentLinkKey(agentId, network), remove ? "" : LINK_VALUE],
        chainId: robinhoodChain.id,
      });
    } catch (err) {
      setActionError(walletErrorMessage(err) ?? `Couldn't ${remove ? "unlink" : "link"} the agent.`);
    } finally {
      setSubmitting(false);
    }
  }

  async function start() {
    if (!address) return;
    setActionError(null);
    setStage(null);
    setNewAgent(null);
    try {
      track("human_verify_started", { testnet: test });
      setSession(await startSelfRegistration(address, network));
    } catch (e) {
      setActionError(`Couldn't start the Self flow: ${(e as Error).message}`);
    }
  }

  const proof = check.status === "done" ? check.proof : null;
  const verified = proof?.verified === true;

  const summary =
    check.status === "checking"
      ? `checking ${test ? "Self testnet" : "Celo"}…`
      : check.status === "error" || proof?.verified === "inconclusive"
      ? "couldn't check right now"
      : verified
      ? `verified human · Self agent #${proof!.agentId}${fmtDate(proof!.proofExpiresAt) ? ` · until ${fmtDate(proof!.proofExpiresAt)}` : ""}`
      : proof?.reason === "not-linked"
      ? `this wallet holds Self agent #${proof.agentId} · not linked yet`
      : "not verified · optional · passport stays on your phone";

  // Collapsed: one quiet strip, like the other name-level actions on this page.
  if (!open && !session && !newAgent) {
    return (
      <div ref={cardRef} className="shadow-card flex flex-col items-start justify-between gap-4 border border-[var(--line-card)] bg-[var(--paper)] px-5 py-[18px] sm:flex-row sm:items-center sm:gap-5">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-2 text-[15px] font-bold tracking-[-0.02em]">
            <SelfLogo />
            {verified ? `${name.name} is human-verified` : "Prove a human holds this name"}
            {test && <span className="data text-[10px] font-normal text-[var(--dim)]">TESTNET</span>}
          </span>
          <span className="data break-words text-[11px] text-[rgba(11,14,8,0.5)]">{summary}</span>
        </div>
        {verified ? (
          <span className="data flex-none text-xs" style={{ color: "var(--olive)" }}>
            ✓ Verified
          </span>
        ) : (
          <button
            type="button"
            className="btn btn-ghost w-full flex-none px-[18px] text-[13.5px] sm:w-auto"
            onClick={() => setOpen(true)}
            disabled={check.status === "checking"}
          >
            {proof?.reason === "not-linked" ? "Link" : "Verify"}
          </button>
        )}
      </div>
    );
  }

  let body: React.ReactNode;
  if (check.status === "checking") {
    body = <p className="data text-xs text-[var(--dim)]">Reading {test ? "Self testnet" : "Celo"}…</p>;
  } else if (check.status === "error" || proof?.verified === "inconclusive") {
    body = (
      <p className="text-sm">
        Couldn&apos;t reach {test ? "Self testnet" : "Celo"} to check. This says nothing about the name.{" "}
        <button type="button" className="link" onClick={() => void recheck()}>
          Try again
        </button>
      </p>
    );
  } else if (verified) {
    body = (
      <>
        <p className="text-sm leading-relaxed">
          <b>Verified human.</b> Linked to Self agent #{proof!.agentId}, which this wallet holds.
          {fmtDate(proof!.proofExpiresAt) && <> The proof is valid until {fmtDate(proof!.proofExpiresAt)}.</>} If
          the name changes hands, the badge goes away.
        </p>
        <button
          type="button"
          className="btn btn-ghost self-start"
          disabled={busy}
          onClick={() => void writeLink(proof!.agentId!, true)}
        >
          {busy ? "Unlinking…" : `Unlink agent #${proof!.agentId}`}
        </button>
      </>
    );
  } else if (newAgent) {
    body = (
      <>
        <p className="text-sm leading-relaxed">
          <b>Passport verified.</b> Self minted agent #{newAgent} to this wallet. Link it to{" "}
          <span className="data">{name.name}</span> to show the badge: one transaction on Robinhood
          Chain, a fraction of a cent in gas.
        </p>
        <button type="button" className="btn btn-ink self-start sm:w-56" disabled={busy} onClick={() => void writeLink(newAgent, false)}>
          {busy ? "Linking…" : `Link agent #${newAgent}`}
        </button>
      </>
    );
  } else if (proof?.reason === "not-linked") {
    body = (
      <>
        <p className="text-sm leading-relaxed">
          This wallet already holds Self agent #{proof.agentId}. Link it to{" "}
          <span className="data">{name.name}</span> to show the badge: one transaction on Robinhood Chain.
        </p>
        <button
          type="button"
          className="btn btn-ink self-start sm:w-56"
          disabled={busy}
          onClick={() => void writeLink(proof.agentId!, false)}
        >
          {busy ? "Linking…" : `Link agent #${proof.agentId}`}
        </button>
      </>
    );
  } else if (proof && proof.reason !== "no-agent" && proof.agentId) {
    body = (
      <>
        <p className="text-sm leading-relaxed">
          Linked to Self agent #{proof.agentId}, but no badge: {FAILURE[proof.reason] ?? proof.reason}
        </p>
        <button
          type="button"
          className="btn btn-ghost self-start"
          disabled={busy}
          onClick={() => void writeLink(proof.agentId!, true)}
        >
          {busy ? "Unlinking…" : `Unlink agent #${proof.agentId}`}
        </button>
      </>
    );
  } else if (session) {
    body = (
      <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={session.scanUrl}
          alt="QR code for the Self app"
          width={184}
          height={184}
          className="flex-none border border-[var(--line-card)] bg-white p-2"
        />
        <div className="flex flex-col gap-3 text-sm leading-relaxed">
          <p>
            Scan this with the <b>Self app</b>
            {test ? " using a mock passport (Settings → Manage ID documents → Generate Mock Document)" : ""}, then
            approve. On your phone,{" "}
            <a className="link" href={session.deepLink}>
              open it in the Self app
            </a>
            .
          </p>
          <StoreLinks />
          <p className="text-xs leading-relaxed text-[var(--dim)]">
            <b>First time using Self?</b> The app registers your passport first. When it says your
            document is verified, scan this QR code again to send the proof.
          </p>
          <p className="data text-[11px] text-[var(--dim)]">
            {!stage || stage === "qr-ready" ? "WAITING FOR THE SELF APP…" : stage.toUpperCase()}
            {session.expiresAt && Number.isFinite(Date.parse(session.expiresAt)) && (
              <>
                {" "}· QR VALID UNTIL{" "}
                {new Date(session.expiresAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
              </>
            )}
          </p>
          <button type="button" className="link self-start text-xs" onClick={() => setSession(null)}>
            Cancel
          </button>
        </div>
      </div>
    );
  } else {
    body = (
      <>
        <p className="max-w-[70ch] text-sm leading-relaxed">
          Show NFT projects and apps that a real person holds <span className="data">{name.name}</span>, without
          revealing who. The{" "}
          <a className="link" href={SELF_DOCS} target="_blank" rel="noopener noreferrer">
            Self app
          </a>{" "}
          reads {test ? "a mock passport" : "your passport's chip"} on your phone and proves it in zero knowledge.
          The proof is free; linking it is one transaction on Robinhood Chain.
        </p>
        <ol className="flex max-w-[70ch] flex-col gap-2 text-sm leading-relaxed">
          {[
            <>Install the <b>Self app</b> and add {test ? "a mock passport (Settings → Manage ID documents → Generate Mock Document)" : "your passport or ID card. It reads the NFC chip; your data stays on your phone"}.</>,
            <>Press <b>Verify with Self</b> and scan the QR code (on your phone, tap the link instead).</>,
            <>Approve in the app. Self mints a soulbound agent to this wallet on {test ? "Celo Sepolia" : "Celo"}, free.</>,
            <>Press <b>Link</b> here: one transaction from this wallet.</>,
          ].map((s, i) => (
            <li key={i} className="flex gap-3">
              <span className="data mt-[2px] flex h-5 w-5 flex-none items-center justify-center border border-[var(--line-card)] text-[10px]">
                {i + 1}
              </span>
              <span>{s}</span>
            </li>
          ))}
        </ol>
        <StoreLinks />
        <button type="button" className="btn btn-ink flex items-center gap-2 self-start" disabled={busy} onClick={() => void start()}>
          <SelfLogo size={16} reverse />
          Verify with Self
        </button>
      </>
    );
  }

  return (
    <div ref={cardRef} className="shadow-card border border-[var(--line-card)] bg-[var(--paper)]">
      <div className="flex items-center justify-between gap-3 px-4 pt-5 sm:px-5">
        <h4 className="h-sub flex items-center gap-2">
          <SelfLogo size={20} />
          Proof of human
        </h4>
        <span className="data text-[10px] tracking-[.06em] text-[var(--dim)]">
          SELF AGENT ID{test ? " · TESTNET" : ""}
        </span>
      </div>
      <div className="flex flex-col gap-4 px-4 pt-4 sm:px-5">{body}</div>
      <div className="flex flex-col gap-2 px-4 pb-5 pt-4 sm:px-5">
        {(actionError || error) && (
          <div className="data break-words text-xs" style={{ color: "var(--bad)" }}>
            {actionError ?? walletErrorMessage(error)}
          </div>
        )}
        {reverted && (
          <div className="data text-xs" style={{ color: "var(--bad)" }}>
            The transaction reverted. Nothing changed.
          </div>
        )}
        <p className="max-w-[80ch] border-t border-[var(--line-card)] pt-3 text-[11px] leading-relaxed text-[var(--faint)]">
          The Self app is a third-party service from Self (self.xyz). HoodFi is not affiliated with Self and does not
          run or control it; your use of it is under Self&apos;s own terms and privacy policy. HoodFi never sees,
          receives or stores passport data. The badge shows only that this name&apos;s current owner holds a Self
          agent with a valid proof of human. It does not identify the person and is not KYC.
        </p>
        {!session && !newAgent && (
          <button type="button" className="link self-start text-xs" onClick={() => setOpen(false)} disabled={busy}>
            Close
          </button>
        )}
      </div>
    </div>
  );
}

function AppleIcon() {
  return (
    <svg width="18" height="22" viewBox="0 0 384 512" aria-hidden fill="currentColor">
      <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
    </svg>
  );
}

function PlayIcon() {
  // Google Play's four-colour mark.
  return (
    <svg width="18" height="20" viewBox="0 0 23 26" aria-hidden>
      <path d="M1 1 L13.5 13 L1 25 Z" fill="#00D7FE" />
      <path d="M1 1 L13.5 13 L17.5 9.3 Z" fill="#00F076" />
      <path d="M1 25 L13.5 13 L17.5 16.7 Z" fill="#FF3A44" />
      <path d="M13.5 13 L17.5 9.3 L22 12 Q22.8 13 22 14 L17.5 16.7 Z" fill="#FFD500" />
    </svg>
  );
}

/** App Store and Google Play badges for the Self app, in the stores' own black badge style. */
function StoreLinks() {
  const badge =
    "inline-flex h-11 items-center gap-[9px] rounded-[8px] border border-[#a6a6a6] bg-black pl-3 pr-4 transition-transform duration-150 hover:-translate-y-[1px]";
  const small = "block text-[9.5px] leading-none tracking-[.01em]";
  const big = "block text-[17px] font-medium leading-[1.1] tracking-[-0.01em]";
  return (
    <div className="flex flex-wrap gap-2">
      {/* Inline colour: the site's unlayered `a { color: inherit }` beats a text utility. */}
      <a className={badge} style={{ color: "#fff" }} href={APP_STORE} target="_blank" rel="noopener noreferrer" aria-label="Download the Self app on the App Store">
        <AppleIcon />
        <span>
          <span className={small}>Download on the</span>
          <span className={big}>App Store</span>
        </span>
      </a>
      <a className={badge} style={{ color: "#fff" }} href={GOOGLE_PLAY} target="_blank" rel="noopener noreferrer" aria-label="Get the Self app on Google Play">
        <PlayIcon />
        <span>
          <span className={`${small} uppercase`}>Get it on</span>
          <span className={big}>Google Play</span>
        </span>
      </a>
    </div>
  );
}
