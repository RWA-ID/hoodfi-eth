/** A record row; `href` makes the value a link out, for the records a visitor can follow. */
const RECORDS: { key: string; value: string; href?: string }[] = [
  { key: "addr", value: "0x6981…0CB8" },
  { key: "avatar", value: "ipfs://Qmaw…" },
  { key: "com.twitter", value: "@theapehood", href: "https://x.com/theapehood" },
  { key: "url", value: "https://apehood.wtf", href: "https://apehood.wtf" },
];

/**
 * What a finished name looks like, drawn flat.
 *
 * Deliberately an illustration rather than a live read: it sits beside the ledger of
 * what a name *is*, and a card wired to real data would be empty for anyone who hasn't
 * minted yet — the section would argue for records by showing none. /search/ is where a
 * real name gets rendered.
 *
 * The name, handle and URL belong to a real project we're showcasing — apehood.hoodfi.eth
 * — and the handle and URL link out to it. The address and the avatar record stay
 * abbreviated so they still read as specimens rather
 * than as data anyone could try to act on.
 */
export function IdentityCard() {
  return (
    <div className="panel shadow-card min-w-0 p-[22px]">
      <div className="label flex items-center justify-between">
        <span>hoodfi identity</span>
        <span>#0412</span>
      </div>

      <div className="mt-5 flex items-center gap-[18px]">
        {/* eslint-disable-next-line @next/next/no-img-element -- static export, no optimizer */}
        <img
          src="/avatars/av-apehood.jpg"
          alt="apehood avatar"
          width={96}
          height={96}
          loading="lazy"
          className="block h-24 w-24 flex-none border border-[color-mix(in_srgb,var(--ink)_30%,transparent)] object-cover"
        />
        <div className="min-w-0">
          <div className="break-words text-[30px] font-extrabold leading-[1.05] tracking-[-0.035em]">
            apehood
            {/* The only break point in the string: at 390px the line has to wrap, and
                without this it splits mid-word as "apehood.hoo / dfi.eth". Same fix
                as ProfileCard. */}
            <wbr />
            <span className="text-[var(--faint)]">.hoodfi.eth</span>
          </div>
          <div className="data mt-2 text-[11.5px] text-[var(--dim)]">0x6981…0CB8</div>
        </div>
      </div>

      <div className="mt-[22px] border-t border-[var(--line)]">
        {RECORDS.map(({ key, value, href }) => (
          <div
            key={key}
            className="data flex justify-between gap-4 border-b border-[var(--line-soft)] py-[11px] text-[12px]"
          >
            <span className="tracking-[0.06em] text-[var(--label)]">{key}</span>
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="truncate font-medium underline decoration-[var(--line)] underline-offset-[3px] transition-colors hover:decoration-[var(--ink)]"
              >
                {value}
              </a>
            ) : (
              <span className="truncate font-medium">{value}</span>
            )}
          </div>
        ))}
      </div>

      <div className="label mt-4 flex items-center gap-2">
        <span
          className="chip-square"
          style={{ background: "var(--resolving)" }}
          aria-hidden
        />
        resolving on all evms, solana, bitcoin and xrp
      </div>
    </div>
  );
}
