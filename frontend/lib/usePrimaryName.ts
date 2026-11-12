"use client";

import { useEnsAvatar, useEnsName, useEnsText } from "wagmi";
import { mainnet } from "wagmi/chains";

/**
 * A connected wallet's ENS primary name and the avatar to draw beside it.
 *
 * Read on mainnet through the Universal Resolver, which follows CCIP for hoodfi names
 * and checks that the name's address record points back at this wallet — so a reverse
 * record someone set without owning the name never shows. Whatever the primary is
 * (a hoodfi name or any other .eth) is what other apps show, so it is what we show too.
 *
 * The avatar is the raw `avatar` record, so NameAvatar can try our own gateway first for
 * an `ipfs://` value. An NFT avatar (`eip155:…`) cannot be fetched as a URL, so for that
 * one form we take the image wagmi resolves through the token's metadata.
 *
 * Every field is undefined while loading or on a failed read; callers fall back to the
 * address, which is always true.
 */
export function usePrimaryName(address: `0x${string}` | undefined): {
  name: string | undefined;
  avatar: string | undefined;
} {
  const { data: name } = useEnsName({
    address,
    chainId: mainnet.id,
    query: { enabled: Boolean(address), staleTime: 5 * 60_000 },
  });

  const { data: record } = useEnsText({
    name: name ?? undefined,
    key: "avatar",
    chainId: mainnet.id,
    query: { enabled: Boolean(name), staleTime: 5 * 60_000 },
  });

  const isNft = Boolean(record?.startsWith("eip155:"));
  const { data: nftImage } = useEnsAvatar({
    name: name ?? undefined,
    chainId: mainnet.id,
    query: { enabled: Boolean(name) && isNft, staleTime: 5 * 60_000 },
  });

  return {
    name: name ?? undefined,
    avatar: (isNft ? nftImage : record) ?? undefined,
  };
}
