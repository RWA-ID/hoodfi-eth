"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAccount, usePublicClient, useReadContract, useSwitchChain } from "wagmi";
import { useAppKit } from "@reown/appkit/react";
import { BaseError, ContractFunctionRevertedError } from "viem";
import { robinhoodChain } from "@/lib/chains";
import { REGISTRAR_ADDRESS, USDC_ADDRESS, ZERO_ADDRESS, erc20Abi, registrarAbi } from "@/lib/contracts";
import { MINT_STATUS, TIER_USD, checkLabel, isShort, tierOf } from "@/lib/labels";
import { useCreditsClosed } from "@/lib/credits";
import { useWriteContractCompat } from "@/lib/useWriteContractCompat";
import { describeWalletError, walletErrorMessage } from "@/lib/errors";
import { track } from "@/lib/analytics";
import { nameShareUrl } from "@/lib/site";
import { HERO_STOCKS, stockLogo } from "@/lib/stockTokens";
import { ShareOnX } from "./ShareOnX";
import { useMintQuery } from "./MintQuery";

/**
 * The homepage hero panel: tokens fly into a name card, and the field under it checks a
 * name and mints it in place.
 *
 * The animation is one rAF loop writing transforms straight onto DOM nodes it owns. No
 * React state per frame. It stops when the panel is off screen or the tab is hidden, and
 * under `prefers-reduced-motion` it draws a single still frame instead.
 *
 * The mint path is the public one only: ETH, or USDG with an exact approval. Short-name
 * credits and partner sales stay on /mint, where MintPanel handles them. Credits are
 * closed on chain (creditSigner is zero), so a short name here is an ordinary tier-priced
 * mint. If that read hasn't landed yet the button waits rather than guessing.
 */

type Coin = { t: string; src: string; p: number };

const COINS: Coin[] = [
  ...HERO_STOCKS.map((s) => ({ t: s.s, src: stockLogo(s), p: s.price })),
  { t: "ETH", src: "/marks/ethereum.png", p: 3000 },
  { t: "BTC", src: "/marks/bitcoin.png", p: 95000 },
  { t: "SOL", src: "/marks/solana.png", p: 180 },
];

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const usd = (n: number) =>
  "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Two significant figures, without the exponent toPrecision falls into below 1e-6. */
const amount = (n: number) => String(Number(n.toPrecision(2)));

type Flight = {
  el: HTMLDivElement;
  lab: HTMLSpanElement;
  coin: Coin;
  t: number;
  dur: number;
  size: number;
  p0: [number, number];
  p1: [number, number];
  qty: number;
};

function coinNode(c: Coin, size: number): HTMLDivElement {
  const d = document.createElement("div");
  d.className = "hs-coin";
  d.style.width = d.style.height = `${size}px`;
  const img = document.createElement("img");
  img.src = c.src;
  img.alt = "";
  img.decoding = "async";
  d.appendChild(img);
  return d;
}

function useStage(stageRef: React.RefObject<HTMLDivElement | null>) {
  const cardRef = useRef<HTMLDivElement>(null);
  const totalRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const stage = stageRef.current;
    const card = cardRef.current;
    const totalEl = totalRef.current;
    if (!stage || !card || !totalEl) return;

    // Warm the cache so the first flight of each logo doesn't arrive as a blank circle.
    COINS.forEach((c) => {
      const i = new Image();
      i.src = c.src;
    });

    let flights: Flight[] = [];
    let spawn = 0.2;
    let target = 0;
    let shown = 0;
    let raf = 0;
    let last = 0;
    let onScreen = true;
    let pulseTimer = 0;

    const narrow = () => stage.clientWidth < 520;
    /**
     * The card's box as drawn, in stage pixels. offsetLeft/offsetTop ignore transforms,
     * and the card is centred by one (translateY(-50%) wide, translateX(-50%) on a
     * phone), so the raw offsets point at its centre line, not its corner. Adding half
     * the height on top of that is what landed every coin on the bottom-left corner.
     * Built from the offsets, not getBoundingClientRect, so the arrival pulse's scale
     * doesn't make the target jump.
     */
    const box = () => {
      const w = card.offsetWidth;
      const h = card.offsetHeight;
      return narrow()
        ? { left: card.offsetLeft - w / 2, top: card.offsetTop, w, h }
        : { left: card.offsetLeft, top: card.offsetTop - h / 2, w, h };
    };
    /** Where a coin lands: the middle of the card's left edge, 6px outside it (top edge on a phone). */
    const landing = (): [number, number] => {
      const b = box();
      return narrow() ? [b.left + b.w / 2, b.top - 6] : [b.left - 6, b.top + b.h / 2];
    };

    function launch(coin: Coin, t = 0): Flight {
      const W = stage!.clientWidth;
      const H = stage!.clientHeight;
      const [tx, ty] = landing();
      const size = coin.t.length > 3 ? 40 : 42;
      const wrap = document.createElement("div");
      wrap.className = "hs-flight";
      const el = coinNode(coin, size);
      const lab = document.createElement("span");
      lab.className = "hs-flight-label";
      lab.textContent = coin.t;
      lab.style.left = `${size + 8}px`;
      lab.style.top = `${size / 2 - 8}px`;
      wrap.append(el, lab);
      stage!.appendChild(wrap);
      let p0: [number, number], p1: [number, number];
      if (narrow()) {
        const x0 = rnd(24, W - 24);
        p0 = [x0, -60];
        p1 = [x0 + (tx - x0) * 0.15 + rnd(-40, 40), H * rnd(0.22, 0.36)];
      } else {
        const y0 = rnd(30, H - 60);
        p0 = [-60, y0];
        p1 = [W * rnd(0.3, 0.45), y0 + (ty - y0) * 0.15 + rnd(-50, 50)];
      }
      return { el: wrap, lab, coin, t, dur: rnd(2.1, 2.7), size, p0, p1, qty: rnd(2, 12) / coin.p };
    }

    function place(f: Flight) {
      const [tx, ty] = landing();
      const e = Math.min(1, f.t);
      const u = 1 - Math.pow(1 - e, 1.6);
      const v = 1 - u;
      const x = v * v * f.p0[0] + 2 * v * u * f.p1[0] + u * u * tx;
      const y = v * v * f.p0[1] + 2 * v * u * f.p1[1] + u * u * ty;
      f.el.style.transform = `translate(${x - f.size / 2}px,${y - f.size / 2}px) scale(${1 - 0.5 * u})`;
      f.el.style.opacity = String(Math.min(1, e * 8, (1 - e) * 10 + 0.15));
      f.lab.style.opacity = String(Math.max(0, 1 - u * 1.6));
    }

    function arrive(f: Flight) {
      f.el.remove();
      target += f.qty * f.coin.p;
      card!.classList.add("hs-pulse");
      clearTimeout(pulseTimer);
      pulseTimer = window.setTimeout(() => card!.classList.remove("hs-pulse"), 180);
      const s = document.createElement("div");
      s.className = "hs-float";
      s.textContent = `+${amount(f.qty)} ${f.coin.t}`;
      const b = box();
      s.style.left = `${b.left + b.w * rnd(0.35, 0.75)}px`;
      s.style.top = `${b.top - 22}px`;
      stage!.appendChild(s);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          s.style.transform = "translate(-50%,-34px)";
          s.style.opacity = "0";
        })
      );
      window.setTimeout(() => s.remove(), 1200);
    }

    function frame(now: number) {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      spawn -= dt;
      if (spawn <= 0) {
        spawn = rnd(0.55, 0.9);
        flights.push(launch(pick(COINS)));
      }
      flights = flights.filter((f) => {
        f.t += dt / f.dur;
        if (f.t >= 1) {
          arrive(f);
          return false;
        }
        place(f);
        return true;
      });
      shown = Math.min(target, shown + Math.max(1.5, (target - shown) * 0.6) * dt);
      if (shown >= 250) target = shown = 0;
      totalEl!.textContent = usd(shown);
      raf = requestAnimationFrame(frame);
    }

    const start = () => {
      if (raf || !onScreen || document.hidden) return;
      last = 0;
      raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // One still frame: three coins mid-flight and a settled total.
      [0.32, 0.55, 0.78].forEach((t, i) => place(launch(COINS[i * 4], t)));
      totalEl.textContent = usd(184.2);
      return () => stage.querySelectorAll(".hs-flight").forEach((n) => n.remove());
    }

    totalEl.textContent = usd(0);
    const io = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      if (onScreen) start();
      else stop();
    });
    io.observe(stage);
    const onVis = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", onVis);
    start();

    return () => {
      stop();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      clearTimeout(pulseTimer);
      stage.querySelectorAll(".hs-flight, .hs-float").forEach((n) => n.remove());
    };
  }, [stageRef]);

  return { cardRef, totalRef };
}

type PayMethod = "eth" | "usdg";

export function HeroSend() {
  const shared = useMintQuery();
  const [localQuery, setLocalQuery] = useState("");
  const query = shared ? shared.query : localQuery;
  const setQuery = shared ? shared.setQuery : setLocalQuery;

  const stageRef = useRef<HTMLDivElement>(null);
  const { cardRef, totalRef } = useStage(stageRef);
  const inputRef = useRef<HTMLInputElement>(null);

  const check = checkLabel(query);
  const label = check.ok ? check.label : "";
  const [debounced, setDebounced] = useState(label);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(label), 350);
    return () => clearTimeout(t);
  }, [label]);

  const [method, setMethod] = useState<PayMethod>("eth");
  const [step, setStep] = useState<"idle" | "approve" | "sign" | "mining">("idle");
  const [minted, setMinted] = useState<{ name: string; hash: `0x${string}` } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { address, isConnected, chainId } = useAccount();
  const { open } = useAppKit();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContractCompat();
  const publicClient = usePublicClient({ chainId: robinhoodChain.id });
  const enabled = Boolean(REGISTRAR_ADDRESS);

  const { data: status, isFetching } = useReadContract({
    address: REGISTRAR_ADDRESS,
    abi: registrarAbi,
    functionName: "status",
    args: [debounced],
    chainId: robinhoodChain.id,
    query: { enabled: enabled && debounced.length > 0 },
  });
  const { data: price } = useReadContract({
    address: REGISTRAR_ADDRESS,
    abi: registrarAbi,
    functionName: "priceOf",
    args: [debounced],
    chainId: robinhoodChain.id,
    query: { enabled: enabled && debounced.length > 0 },
  });
  const { data: allowance, refetch: refetchAllowance } = useReadContract({
    address: USDC_ADDRESS,
    abi: erc20Abi,
    functionName: "allowance",
    args: [address ?? ZERO_ADDRESS, REGISTRAR_ADDRESS ?? ZERO_ADDRESS],
    chainId: robinhoodChain.id,
    query: { enabled: Boolean(USDC_ADDRESS && REGISTRAR_ADDRESS && address) && method === "usdg" },
  });
  const creditsClosed = useCreditsClosed();

  // Until the read matches what was typed, `status` describes the previous name.
  const settled = label && label === debounced && !isFetching ? status : undefined;
  const short = isShort(debounced);
  const tier = debounced ? tierOf(debounced) : 3;
  // Credits open → a short name could be free on /mint. Unknown → don't charge yet.
  const shortWaits = short && creditsClosed !== true;
  const available = settled === MINT_STATUS.AVAILABLE && price !== undefined;
  const busy = step !== "idle";

  const verdict: { text: string; tone: "ok" | "bad" | "warn" | "dim" } = !query
    ? { text: "", tone: "dim" }
    : !check.ok
    ? { text: check.reason, tone: "bad" }
    : settled === undefined
    ? { text: "Checking…", tone: "dim" }
    : settled === MINT_STATUS.AVAILABLE
    ? { text: "Available", tone: "ok" }
    : settled === MINT_STATUS.TAKEN
    ? { text: "Taken", tone: "bad" }
    : settled === MINT_STATUS.LOCKED
    ? { text: "Premium · see short names", tone: "warn" }
    : settled === MINT_STATUS.BLOCKED
    ? { text: "Reserved by the registry", tone: "bad" }
    : { text: "Not a mintable name", tone: "bad" };

  const cta = step === "approve"
    ? "Approve USDG…"
    : step === "sign"
    ? "Confirm in wallet…"
    : step === "mining"
    ? "Minting…"
    : !query || !check.ok
    ? "Check · from $3"
    : settled === undefined
    ? "Checking…"
    : available
    ? shortWaits
      ? "Mint on /mint"
      : `${isConnected ? "Mint" : "Connect & mint"} · $${TIER_USD[tier]}`
    : settled === MINT_STATUS.TAKEN
    ? "Look it up"
    : "Try another";

  /** Run the mint on our own RPC first: wallets can drop the revert reason, ours keeps it. */
  async function simulate(call: object) {
    if (!publicClient || !address) return null;
    try {
      await publicClient.simulateContract({ ...call, account: address } as Parameters<
        typeof publicClient.simulateContract
      >[0]);
      return null;
    } catch (e) {
      if (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError))
        return walletErrorMessage(e);
      return null; // a pre-check that can't run must not block the mint
    }
  }

  async function onAction() {
    setError(null);
    if (!query || !check.ok) {
      inputRef.current?.focus();
      return;
    }
    if (settled === MINT_STATUS.TAKEN) {
      window.location.href = `/search/?q=${encodeURIComponent(debounced)}`;
      return;
    }
    if (settled === MINT_STATUS.LOCKED) {
      window.location.href = "/short-names/";
      return;
    }
    if (!available || !REGISTRAR_ADDRESS || !price) return;
    if (shortWaits) {
      window.location.href = `/mint/?q=${encodeURIComponent(debounced)}`;
      return;
    }
    if (!isConnected || !address) {
      track("connect_opened");
      open();
      return;
    }
    const name = debounced;
    const [wei, usdg] = price;
    try {
      if (chainId !== robinhoodChain.id) await switchChainAsync({ chainId: robinhoodChain.id });
      track("mint_started", { tier: String(tier), method, from: "hero" });
      let hash: `0x${string}`;
      if (method === "usdg") {
        if (!USDC_ADDRESS) return;
        if ((allowance ?? 0n) < usdg) {
          setStep("approve");
          const approval = await writeContractAsync({
            address: USDC_ADDRESS,
            abi: erc20Abi,
            functionName: "approve",
            args: [REGISTRAR_ADDRESS, usdg],
            chainId: robinhoodChain.id,
          });
          const r = await publicClient!.waitForTransactionReceipt({ hash: approval });
          if (r.status !== "success") throw new Error("The USDG approval reverted.");
          await refetchAllowance();
        }
        const call = {
          address: REGISTRAR_ADDRESS,
          abi: registrarAbi,
          functionName: "registerWithUsdc",
          args: [name],
          chainId: robinhoodChain.id,
        } as const;
        const refused = await simulate(call);
        if (refused) throw new Error(refused);
        setStep("sign");
        hash = await writeContractAsync(call);
      } else {
        const call = {
          address: REGISTRAR_ADDRESS,
          abi: registrarAbi,
          functionName: "register",
          args: [name],
          value: wei,
          chainId: robinhoodChain.id,
        } as const;
        const refused = await simulate(call);
        if (refused) throw new Error(refused);
        setStep("sign");
        hash = await writeContractAsync(call);
      }
      setStep("mining");
      // A mined revert does not throw: check the status, or a failed mint reads as success.
      const receipt = await publicClient!.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The mint transaction reverted. Nothing was charged beyond gas.");
      track("mint_completed", { tier: String(tier), from: "hero" });
      setMinted({ name, hash });
    } catch (e) {
      track("mint_failed", { tier: String(tier) });
      console.error("[hoodfi] hero mint failed", describeWalletError(e));
      setError(e instanceof Error && !(e instanceof BaseError) ? e.message : walletErrorMessage(e));
    } finally {
      setStep("idle");
    }
  }

  const shownName = minted?.name ?? (label || "mike");
  const toneColor = {
    ok: "var(--lime)",
    bad: "var(--status-bad)",
    warn: "var(--status-warn)",
    dim: "var(--label)",
  }[verdict.tone];

  return (
    <div className="hs on-ink">
      <div className="hs-bar data">
        <span className="flex items-center gap-2" style={{ color: "var(--lime)" }}>
          <span className="hs-dot" aria-hidden />
          Send &amp; receive to a name
        </span>
        <span className="hs-bar-note text-[var(--label)]">Illustration</span>
      </div>

      <div ref={stageRef} className="hs-stage" aria-hidden>
        <div ref={cardRef} className="hs-card">
          <div className="flex items-center gap-2.5">
            <img src="/hoodfi-h.png" alt="" width={30} height={30} className="hs-h" />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="hs-micro">YOUR NAME</span>
              <span className="data truncate text-[15px] font-semibold">{shownName}.hoodfi.eth</span>
            </div>
          </div>
          <div className="my-[14px] mb-2.5 h-px bg-[#d6d6cc]" />
          <div className="hs-micro">RECEIVED</div>
          <div className="mt-1.5 flex flex-col gap-2.5">
            <span ref={totalRef} className="data hs-total">
              $0.00
            </span>
            <div className="hs-marq">
              <div className="hs-marq-row">
                {[...COINS, ...COINS].map((c, i) => (
                  <span key={`${c.t}-${i}`} className="hs-mini">
                    <img src={c.src} alt="" loading="lazy" />
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="hs-foot">
        {minted ? (
          <div className="flex flex-col gap-3">
            <div className="data text-[11px] uppercase" style={{ color: "var(--lime)", letterSpacing: "0.2em" }}>
              Minted · yours for life
            </div>
            <div className="break-words text-[26px] font-extrabold leading-none tracking-[-0.03em] text-[var(--fg)]">
              {minted.name}
              <span className="text-[var(--faint)]">.hoodfi.eth</span>
            </div>
            <p className="text-[13.5px] leading-relaxed text-[var(--dim)]">
              Stock tokens and crypto sent to this name now land in your wallet. Add an
              avatar and your Bitcoin or Solana address next.
            </p>
            <div className="flex flex-wrap gap-2">
              <Link href="/manage/" className="btn btn-lime flex-1">
                Set up your name
              </Link>
              <ShareOnX
                text={`I just minted ${minted.name}.hoodfi.eth on Robinhood Chain. Send me stock tokens and crypto to one name, no 0x address. Get yours:`}
                url={nameShareUrl(minted.name)}
                className="btn btn-ghost flex-1"
                eventLabel="mint_success"
              >
                Share on X
              </ShareOnX>
            </div>
            <div className="data flex justify-between text-[11px] uppercase text-[var(--label)]" style={{ letterSpacing: "0.14em" }}>
              <a
                className="link"
                href={`${robinhoodChain.blockExplorers.default.url}/tx/${minted.hash}`}
                target="_blank"
                rel="noreferrer"
              >
                View transaction
              </a>
              <button
                type="button"
                className="uppercase hover:text-[var(--fg)]"
                onClick={() => {
                  setMinted(null);
                  setQuery("");
                }}
              >
                Mint another
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="data flex items-baseline justify-between gap-3 text-[11px] uppercase" style={{ letterSpacing: "0.2em" }}>
              <span className="text-[var(--label)]">Check a name</span>
              <span className="truncate" style={{ color: toneColor }} aria-live="polite">
                {verdict.text}
              </span>
            </div>
            <form
              className="hs-row"
              onSubmit={(e) => {
                e.preventDefault();
                onAction();
              }}
            >
              <label className="hs-field">
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                  placeholder="yourname"
                  maxLength={32}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  aria-label="Name to check"
                  disabled={busy}
                />
                <span className="data shrink-0 text-[15px]" style={{ color: "var(--lime)" }}>
                  .hoodfi.eth
                </span>
              </label>
              <button
                type="submit"
                className={`hs-btn data ${available && !shortWaits ? "hs-btn-mint" : ""}`}
                disabled={busy || !enabled}
              >
                {cta}
              </button>
            </form>
            <div className="hs-meta data">
              {available && !shortWaits ? (
                <span className="flex items-center gap-1">
                  <span className="mr-1">Pay in</span>
                  {(["eth", "usdg"] as PayMethod[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMethod(m)}
                      disabled={busy || (m === "usdg" && !USDC_ADDRESS)}
                      className={`hs-pay ${method === m ? "hs-pay-on" : ""}`}
                      aria-pressed={method === m}
                    >
                      {m === "eth" ? "ETH" : "USDG"}
                    </button>
                  ))}
                </span>
              ) : (
                <span>Pay in ETH or USDG</span>
              )}
              <span>One payment · no renewals</span>
            </div>
            {error && (
              <div className="data break-words text-[12px] leading-relaxed" style={{ color: "var(--status-bad)" }}>
                {error}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
