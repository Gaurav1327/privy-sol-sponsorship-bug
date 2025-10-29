"use client";

import { useEffect, useMemo, useState } from "react";
import Section from "../reusables/section";
import { showErrorToast, showSuccessToast } from "@/components/ui/custom-toast";
import {
  useWallets as useSolanaWallets,
  useSignAndSendTransaction as useSendTransactionSolana,
} from "@privy-io/react-auth/solana";
import bs58 from "bs58";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import {
  getAssociatedTokenAddress,
  createTransferInstruction,
  createAssociatedTokenAccountInstruction,
} from "@solana/spl-token";

type SolanaTransferTx = {
  to: string;
  tokenAddress: string; 
  amount: number; 
};

type WalletInfo = {
  address: string;
  type: "solana";
  name: string;
};

const DEFAULT_EXAMPLE: SolanaTransferTx[] = [
  {
    to: "7jbHe5Md6wah2GnR6K4ifiFQKMZR3VgzUaQSVdve7EVC", 
    tokenAddress: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amount: 0.0001,
  },
  {
    to: "76Y6HqjrjvgTMhQ2EnEVbx4NT2qeuaghFwAdr8xwt6re", // replace with a real recipient
    tokenAddress: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC on mainnet
    amount: 0.0001, // assumes 6 decimals for SPL tokens (e.g., USDC)
  },
];

const SendTransaction = () => {
  const { wallets: walletsSolana } = useSolanaWallets();
  const { signAndSendTransaction: sendTransactionSolana } = useSendTransactionSolana();

  const allWallets = useMemo<WalletInfo[]>(() => {
    return walletsSolana.map((wallet) => ({
      address: wallet.address,
      type: "solana" as const,
      name: wallet.address,
    }));
  }, [walletsSolana]);

  const [selectedWallet, setSelectedWallet] = useState<WalletInfo | null>(null);
  const [jsonInput, setJsonInput] = useState<string>(
    JSON.stringify(DEFAULT_EXAMPLE, null, 2)
  );
  const [isSending, setIsSending] = useState(false);

  useEffect(() => {
    if (allWallets.length > 0 && !selectedWallet) {
      setSelectedWallet(allWallets[0]);
    }
  }, [allWallets, selectedWallet]);

  const handleSendBatchSolana = async () => {
    if (!selectedWallet) {
      showErrorToast("Please select a Solana wallet");
      return;
    }

    let solTxs: SolanaTransferTx[] = [];
    try {
      const parsed = JSON.parse(jsonInput);
      if (!Array.isArray(parsed)) throw new Error("Input must be an array");
      solTxs = parsed;
    } catch (e) {
      console.error(e);
      showErrorToast("Invalid JSON input for transactions");
      return;
    }

    // Basic validation
    for (const tx of solTxs) {
      if (!tx || typeof tx !== "object") {
        showErrorToast("Each entry must be an object");
        return;
      }
      if (!tx.to || typeof tx.to !== "string") {
        showErrorToast("Missing or invalid 'to' field");
        return;
      }
      if (!tx.tokenAddress || typeof tx.tokenAddress !== "string") {
        showErrorToast("Missing or invalid 'tokenAddress' field");
        return;
      }
      if (typeof tx.amount !== "number" || tx.amount <= 0) {
        showErrorToast("'amount' must be a positive number");
        return;
      }
    }

    setIsSending(true);
    try {
      const solanaAddress = selectedWallet.address;
      const connection = new Connection(process.env.NEXT_PUBLIC_SOLANA_RPC_URL!);

      const latestBlockhash = await connection.getLatestBlockhash();

      const ataCreationTx = new Transaction();
      ataCreationTx.feePayer = new PublicKey(solanaAddress);
      ataCreationTx.recentBlockhash = latestBlockhash.blockhash;

      const transferTx = new Transaction();
      transferTx.feePayer = new PublicKey(solanaAddress);
      transferTx.recentBlockhash = latestBlockhash.blockhash;

      for (const tx of solTxs) {
        if (tx.tokenAddress === "SOL") {
          transferTx.add(
            SystemProgram.transfer({
              fromPubkey: new PublicKey(solanaAddress),
              toPubkey: new PublicKey(tx.to),
              lamports: BigInt(Math.round(tx.amount * 1_000_000_000)),
            })
          );
        } else {
          const mintPubkey = new PublicKey(tx.tokenAddress);

          const senderATA = await getAssociatedTokenAddress(
            mintPubkey,
            new PublicKey(solanaAddress)
          );

          const senderATAInfo = await connection.getAccountInfo(senderATA);
          if (!senderATAInfo) {
            console.error("SENDER ATA DOES NOT EXIST:", senderATA.toBase58());
            throw new Error(
              "Sender does not have an associated token account for this token"
            );
          }

          const recipientPubkey = new PublicKey(tx.to);
          const recipientATA = await getAssociatedTokenAddress(
            mintPubkey,
            recipientPubkey
          );

          const accountInfo = await connection.getAccountInfo(recipientATA);
          if (!accountInfo) {
            ataCreationTx.add(
              createAssociatedTokenAccountInstruction(
                new PublicKey(solanaAddress),
                recipientATA,
                recipientPubkey,
                mintPubkey
              )
            );
          }

          const amountInSmallest = BigInt(Math.round(tx.amount * 1_000_000));
          transferTx.add(
            createTransferInstruction(
              senderATA,
              recipientATA,
              new PublicKey(solanaAddress),
              amountInSmallest
            )
          );
        }
      }

      // First, create ATAs if needed
      if (ataCreationTx.instructions.length) {
        const ataReceipt = await sendTransactionSolana({
          transaction: ataCreationTx.serialize({ requireAllSignatures: false }),
          wallet: walletsSolana[0],
          chain: "solana:mainnet" as const,
          options: { 
            commitment: "confirmed", 
            sponsor: true
          },
        });
        console.log("ATA creation receipt", ataReceipt);
      }

      // Then, send transfers
      const receipt = await sendTransactionSolana({
        transaction: transferTx.serialize({ requireAllSignatures: false }),
        wallet: walletsSolana[0],
        chain: "solana:mainnet" as const,
        options: { 
          commitment: "confirmed", 
          sponsor: true
        },
});

      // Try to normalize signature output as base58 if possible
      try {
        const encoded =
          (receipt && (receipt as any).signature &&
            bs58.encode((receipt as any).signature)) ||
          undefined;
        if (encoded) {
          showSuccessToast(`Batch sent. Signature: ${encoded}`);
          return;
        }
      } catch {}

      showSuccessToast("Batch sent successfully");
    } catch (err: any) {
      console.error("Solana batch transfer error", err);
      showErrorToast(err?.message || "Failed to send batch");
    } finally {
      setIsSending(false);
    }
  };

  const availableActions = [
    {
      name: isSending ? "Sending..." : "Send batch (Solana)",
      function: () => {
        if (!isSending) handleSendBatchSolana();
      },
      disabled: isSending || !selectedWallet,
    },
  ];

  return (
    <Section
      name="Send multiple transfers (Solana)"
      description={
        "Create and send a batch of SOL and SPL token transfers. If a recipient token account does not exist, it will be created first."
      }
      filepath="src/components/sections/send-transaction"
      actions={availableActions}
    >
      <div className="mb-4">
        <label htmlFor="wallet-select-solana" className="block text-sm font-medium mb-2">
          Select Solana wallet:
        </label>
        <div className="relative">
          <select
            id="wallet-select-solana"
            value={selectedWallet?.address || ""}
            onChange={(e) => {
              const wallet = allWallets.find((w) => w.address === e.target.value);
              setSelectedWallet(wallet || null);
            }}
            className="w-full pl-3 pr-8 py-2 border border-[#E2E3F0] rounded-md bg-white text-black focus:outline-none focus:ring-1 focus:ring-black appearance-none"
          >
            {allWallets.length === 0 ? (
              <option value="">No Solana wallets available</option>
            ) : (
              <>
                <option value="">Select a wallet</option>
                {allWallets.map((wallet) => (
                  <option key={wallet.address} value={wallet.address}>
                    {wallet.address} [solana]
                  </option>
                ))}
              </>
            )}
          </select>
          <div className="absolute inset-y-0 right-0 flex items-center px-2 pointer-events-none">
            <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </div>
        </div>
      </div>

      <div className="mb-2">
        <label htmlFor="json-input" className="block text-sm font-medium mb-2">
          Transactions JSON (array of {`{ to, tokenAddress, amount }`}):
        </label>
        <textarea
          id="json-input"
          value={jsonInput}
          onChange={(e) => setJsonInput(e.target.value)}
          rows={10}
          className="w-full p-3 border border-[#E2E3F0] rounded-md font-mono text-sm bg-white text-black"
        />
        <p className="text-xs text-gray-600 mt-2">
          Use tokenAddress "SOL" for native SOL. SPL tokens assume 6 decimals.
        </p>
      </div>
    </Section>
  );
};

export default SendTransaction;


