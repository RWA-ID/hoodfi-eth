export {
  createHoodfiClient,
  HoodfiError,
  type HoodfiClient,
  type HoodfiClientOptions,
  type HoodfiErrorCode,
  type NameCheck,
  type NameProfile,
  type SendAddress,
  type AddressLookup,
  type OwnedName,
  type Registration,
  type TxStep,
  type TextKey,
  type HumansForOptions,
} from './client.js'
export {
  SELF_AGENT_REGISTRIES,
  SELF_AGENT_API,
  AGENT_LINK_VALUE,
  REGISTRY_DEPLOY_BLOCK,
  selfAgentLinkKey,
  erc7930Address,
  dedupeByHuman,
  type SelfNetwork,
  type HumanProof,
  type HumanProofReason,
  type HumanCheckOptions,
  type HumanAsOf,
  type WalletHuman,
  type WalletHumanStatus,
} from './human.js'
export { CHAINS, SEND_CHAINS, paymentCaveat, type SendChain } from './coins.js'
export {
  checkHoodfiName,
  checkLabel,
  fullName,
  normalizeLabel,
  tierOf,
  MAX_LABEL_LENGTH,
  PUBLIC_MIN_LENGTH,
  STATUS_TEXT,
  type NameStatus,
} from './labels.js'
export { decodeContenthash, type ContentHash } from './contenthash.js'
export { registrarAbi, registryAbi } from './abi.js'
export * from './constants.js'
