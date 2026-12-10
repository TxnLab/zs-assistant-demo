/** What the app account holds, read from the network's public algod. */
import { type Client, type NetworkName, chainAlgod } from '@txnlab/zerosignal'

// The USDC asset ZeroSignal pays in, per network.
const USDC: Partial<Record<NetworkName, bigint>> = {
  mainnet: 31566704n,
  testnet: 10458941n,
}

/**
 * Base units of USDC (millionths of a dollar), or null when the account has no
 * USDC holding: it was never set up, or the user switched the app off, which
 * empties and closes it.
 *
 * USDC is all an app has to watch. The account also holds a little ALGO, but
 * the node that answers pays the network fees for a request and its payment.
 */
export async function readBalance(
  zs: Client,
  address: string,
): Promise<bigint | null> {
  const info = await chainAlgod(zs.config).accountInformation(address).do()
  const network = zs.config.network.network as NetworkName
  const usdcId = USDC[network]
  const holdings = info.assets ?? []
  // Off mainnet and testnet the asset id is the deployment's own. The account
  // holds one asset, the one Connect opted it into.
  const holding =
    usdcId === undefined
      ? holdings[0]
      : holdings.find((h) => h.assetId === usdcId)
  return holding ? holding.amount : null
}
