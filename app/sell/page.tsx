'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import {
  Search, Plus, Minus, Trash2, Wifi, WifiOff, LogOut,
  ShoppingCart, UserPlus, Receipt as ReceiptIcon,
  Loader2, User, FileText, PauseCircle, PlayCircle, ShieldCheck, LifeBuoy,
  Settings as Cog, Menu, ChevronRight, Clock, Check, Bell, Volume2, VolumeX,
} from 'lucide-react';
import { PosProduct, PosCustomer, PosSale, HeldSale, IssueType } from '@/lib/types';
import { recordSale, saveHeld, deleteHeld, saveAssist, replaceCatalog } from '@/lib/db';
import { flushOutbox } from '@/lib/sync';
import { CartLine, computeTotals, cartCount, lineKey, lineTotal, toSaleLines, newSaleId, saleRefPrefix, pctToAmount, maxDiscountPctInCart, snapCartonQty } from '@/lib/cart';
import { CATALOG_PAGE_SIZE, fetchCatalog, quoteSale, listPosTransfers, refreshPosTransfer, verifySupervisor, type PosTransfer, type SupervisorApproval } from '@/lib/remote';
import { buildReport, ShiftReport } from '@/lib/shift';
import { fmt } from '@/lib/money';
import { cacheReceipt } from '@/lib/transactions';
import { CheckoutModal } from '@/components/checkout-modal';
import { RepayCreditModal } from '@/components/checkout-activity';
import { checkoutOptions, openPaymentReviews, pendingCheckout, recoverPendingCheckout, type Checkout, type CheckoutOptions } from '@/lib/checkouts';
import { ownOpenReviews } from '@/components/payment-review-list';
import { recoverCheckoutReceipts } from '@/lib/checkout-history';
import { confirmedTransferSale } from '@/lib/receipt';
import { ReportModal, PinGate } from '@/components/shift-panels';
import { RequestHelpModal, MyRequests } from '@/components/assist-panels';
import { DiscountModal } from '@/components/discount-modal';
import { HeldModal } from '@/components/held-modal';
import { CustomerModal } from '@/components/customer-modal';
import { UnitPicker } from '@/components/unit-picker';
import { RequireShift } from '@/components/route-guards';
import { SellSkeleton } from '@/components/skeletons';
import { useTill } from '@/contexts/till-context';
import { REVIEW_ALERT_KINDS, useLiveTill } from '@/contexts/live-till-context';
import { PushToggle } from '@/components/push-toggle';
import { newAssistId } from '@/lib/assist';
import { can, canFully, roleLabel } from '@/lib/permissions';
import { SalesOsBrand } from '@/components/brand';
import { ThemeToggle } from '@/components/theme-provider';

export default function SellPage() {
  return (
    <RequireShift skeleton={<SellSkeleton />}>
      <SellScreen />
    </RequireShift>
  );
}

function SellScreen() {
  const { enabled: liveEnabled, connected: liveConnected, setActivity, sound, toggleSound, notices } = useLiveTill();
  const liveConnectedRef = useRef(liveConnected);
  useEffect(() => { liveConnectedRef.current = liveConnected; }, [liveConnected]);
  const paymentNotices = notices.filter(notice => notice.kind === 'payment-confirmed').map(notice => notice.id).join(',');
  const reviewNotices = notices.filter(notice => REVIEW_ALERT_KINDS.includes(notice.kind)).map(notice => notice.id).join(',');
  const router = useRouter();
  const {
    store, catalog, setCatalog, customers, cashier, shift, sales, held, assists,
    online, pending, syncing, todayCount, refreshSyncState,
    logout, closeShift, setActingSupervisor, manualSync, copyPayloadForCrm,
  } = useTill();

  const refreshAvailability = useCallback(async () => {
    const hubId = store?.hubId || store?.storeId;
    if (!online || !hubId || !store?.deviceId) return;
    try {
      const items = await fetchCatalog(hubId, store.deviceId);
      await replaceCatalog(items); setCatalog(items);
    } catch { /* Cached quantities are advisory; checkout still requires server validation. */ }
  }, [online, store?.hubId, store?.storeId, store?.deviceId, setCatalog]);
  useEffect(() => {
    void refreshAvailability();
    const timer = window.setInterval(() => void refreshAvailability(), 30_000);
    window.addEventListener('focus', refreshAvailability);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refreshAvailability); };
  }, [refreshAvailability]);

  const draftKey = `pos.cart.${store?.deviceId}:${store?.hubId || store?.storeId}:${cashier?.id}:${shift?.id}`;
  const [draft] = useState<{ lines: CartLine[]; customer: PosCustomer | null; orderDiscount: number }>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(draftKey) || 'null');
      if (saved && Array.isArray(saved.lines) && saved.lines.every((line: CartLine) =>
        line?.product && typeof line.product.id === 'string' && Number.isFinite(line.qty) && line.qty > 0 &&
        Number.isSafeInteger(line.unitPrice) && line.unitPrice >= 0 && Number.isSafeInteger(line.discount) && line.discount >= 0 && typeof line.saleUnit === 'string')) {
        return { lines: saved.lines, customer: typeof saved.customer?.id === 'string' && typeof saved.customer?.name === 'string' ? saved.customer : null,
          orderDiscount: Number.isSafeInteger(saved.orderDiscount) && saved.orderDiscount >= 0 ? saved.orderDiscount : 0 };
      }
    } catch { /* A damaged local draft must not prevent opening the till. */ }
    return { lines: [], customer: null, orderDiscount: 0 };
  });
  const [lines, setLines] = useState<CartLine[]>(draft.lines);
  useEffect(() => {
    setLines(current => {
      let changed = false;
      const next = current.map(line => {
        const product = catalog.find(item => item.id === line.product.id);
        if (!product) return line;
        const price = line.saleUnit === 'Carton' ? product.cartonPrice || 0 : product.price;
        if (price === line.unitPrice) return line;
        changed = true;
        return { ...line, product, unitPrice: price };
      });
      return changed ? next : current;
    });
  }, [catalog]);

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [visibleLimit, setVisibleLimit] = useState(CATALOG_PAGE_SIZE);
  const [customer, setCustomer] = useState<PosCustomer | null>(draft.customer);
  const [orderDiscount, setOrderDiscount] = useState(draft.orderDiscount);
  useEffect(() => {
    sessionStorage.setItem(draftKey, JSON.stringify({ lines, customer: customer ? { id: customer.id, name: customer.name } : null, orderDiscount }));
  }, [draftKey, lines, customer, orderDiscount]);
  const [discountFor, setDiscountFor] = useState<string | 'cart' | null>(null);
  const [discountApproved, setDiscountApproved] = useState(false);
  const [discountGate, setDiscountGate] = useState(false);

  const [showCustomers, setShowCustomers] = useState(false);
  const [lastSale, setLastSale] = useState<PosSale | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [showMyRequests, setShowMyRequests] = useState(false);
  const [report, setReport] = useState<{ data: ShiftReport; kind: 'X' | 'Z' } | null>(null);
  const [showHeld, setShowHeld] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [mobileView, setMobileView] = useState<'products' | 'cart'>('products');
  const [picking, setPicking] = useState<PosProduct | null>(null);
  const [quote, setQuote] = useState<{ subtotal: number; discount: number; tax: number; total: number } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState('');
  const [quoteRetry, setQuoteRetry] = useState(0);
  const [transfers, setTransfers] = useState<PosTransfer[]>([]);
  const [v2Options, setV2Options] = useState<CheckoutOptions | null>(null);
  const [showCheckout, setShowCheckout] = useState(false);
  const [activeCheckout, setActiveCheckout] = useState<Checkout | null>(null);
  const [checkoutCart, setCheckoutCart] = useState<Record<string, unknown> | undefined>();

  const [repayingCredit, setRepayingCredit] = useState(false);
  const [customerIntent, setCustomerIntent] = useState<'checkout' | 'repay' | null>(null);
  const completedCheckouts = useRef(new Set<string>());
  const receiptBaseline = useRef(false);
  const [optionsError, setOptionsError] = useState('');
  const [optionsRetry, setOptionsRetry] = useState(0);
  useEffect(() => {
    setActivity(showCheckout ? 'checking-out' : showCustomers ? 'selecting-customer' : lines.length ? 'building-cart' : 'idle');
  }, [showCheckout, showCustomers, lines.length, setActivity]);
  useEffect(() => () => setActivity('idle'), [setActivity]);
  useEffect(() => {
    if (!lastSale) return;
    const receipt = lastSale;
    void cacheReceipt(receipt).then(() => { setLastSale(null); router.push('/history/' + encodeURIComponent(receipt.id)); }).catch(() => toast.error('Could not open receipt. Retry from Transactions.'));
  }, [lastSale, router]);
  useEffect(() => { if (online && cashier) { void checkoutOptions().then(options => { setOptionsError(''); setV2Options(options); }).catch(() => { setV2Options(null); setOptionsError('Could not load checkout settings.'); }); } }, [online, cashier?.id, optionsRetry]);
  // Catch up on payments that completed while this till wasn't watching. Each pass asks only for
  // checkouts completed since the last one seen (see lib/checkout-history), never the whole history.
  const recoverReceipts = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    if (!online || !v2Options) return;
    let active = true, running = false;
    const recover = async () => { if (running) return; running = true;
      try { const receipts = await recoverCheckoutReceipts(store?.deviceId || '', cashier?.id || ''); if (!active) return;
        for (const receipt of receipts) if (!sales.some(sale => sale.id === receipt.id) && !completedCheckouts.current.has(receipt.id)) {
          completedCheckouts.current.add(receipt.id);
          if (receiptBaseline.current && !liveConnectedRef.current && receipt.paymentMode !== 'full_credit') toast.success(receipt.kind === 'repayment' ? `Credit repayment received: ${receipt.customerName || 'Customer'} · #${receipt.id}` : `Payment received: ${receipt.customerName || 'Customer'} · #${receipt.id}`, { id: `payment:${receipt.id}`, action: { label: 'View receipt', onClick: () => { setShowCheckout(false); setLastSale(receipt); } } });
        }
        receiptBaseline.current = true; await refreshSyncState();
      } catch { /* Existing receipts remain available offline. */ } finally { running = false; }
    };
    recoverReceipts.current = recover;
    void recover();
    const onVisible = () => { if (document.visibilityState === 'visible') void recover(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; recoverReceipts.current = null; document.removeEventListener('visibilitychange', onVisible); };
  }, [online, Boolean(v2Options), store?.deviceId, cashier?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The live socket announces payments, so poll only while it is down. On (re)connect, catch up once.
  useEffect(() => {
    if (!online || !v2Options) return;
    if (liveConnected) { void recoverReceipts.current?.(); return; }
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void recoverReceipts.current?.(); }, 60_000);
    return () => clearInterval(timer);
  }, [online, Boolean(v2Options), liveConnected]);
  // A payment notice arrived on the live socket: fetch its receipt now.
  useEffect(() => { if (paymentNotices) void recoverReceipts.current?.(); }, [paymentNotices]);
  // This cashier's sales sent for payment review and not settled yet (badge on Checkouts).
  const [openReviews, setOpenReviews] = useState<Checkout[]>([]);
  const [closeReviews, setCloseReviews] = useState<Checkout[] | 'loading' | 'error' | null>(null);
  const cashierId = cashier?.id;
  useEffect(() => {
    if (!online || !cashierId) return;
    let active = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      void openPaymentReviews().then(page => { if (active) setOpenReviews(ownOpenReviews(page.data, cashierId)); }).catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 120_000);
    return () => { active = false; clearInterval(timer); };
  }, [online, cashierId, reviewNotices, showCheckout]);
  const rejectedReviews = openReviews.filter(row => row.paymentReview?.state === 'rejected').length;
  const settlingTransfers = useRef(new Set<string>());
  const notifiedTransfers = useRef(new Set<string>());

  const categories = useMemo(() => ['All', ...Array.from(new Set(catalog.map((p) => p.category)))], [catalog]);
  const visible = useMemo(() => catalog.filter((p) =>
    p.isActive
    && (category === 'All' || p.category === category)
    && (!search || p.name.toLowerCase().includes(search.toLowerCase()) || p.sku.toLowerCase().includes(search.toLowerCase()))
  ), [catalog, category, search]);

  const totals = computeTotals(lines, {
    orderDiscount, taxRatePct: store?.taxRatePct, taxInclusive: store?.taxInclusive,
  });
  const payable = online && quote ? quote : totals;
  const { subtotal, discount, tax, total } = payable;

  useEffect(() => {
    if (!online || !lines.length || !store?.deviceId) {
      setQuote(null);
      setQuoting(false);
      setQuoteError('');
      return;
    }
    const hubId = store.hubId || store.storeId;
    if (!hubId) {
      setQuote(null);
      setQuoting(false);
      return;
    }
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    setQuoting(true);
    const handle = setTimeout(() => {
      void quoteSale({
        hubId,
        deviceId: store.deviceId,
        orderDiscount,
        lines: lines.map((l) => ({
          productId: l.product.id,
          saleUnit: l.saleUnit,
          qty: l.qty,
          discount: l.discount,
          ...(l.saleUnit === 'Carton' && Number(l.saleWeightKg) > 0
            ? { saleWeightKg: Number(l.saleWeightKg) }
            : {}),
        })),
      }).then((next) => {
        if (!cancelled) { setQuote(next); setQuoteError(''); }
      }).catch((error: Error & { status?: number }) => {
        if (cancelled) return;
        setQuote(null);
        // The server's reason (e.g. "Insufficient available stock for Panla") is shown as is.
        // No status means the server was not reached: say so and try again.
        if (error.status) { setQuoteError(error.message); return; }
        setQuoteError('Couldn’t reach the server to check the price. Retrying…');
        retry = setTimeout(() => setQuoteRetry((n) => n + 1), 5000);
      }).finally(() => {
        if (!cancelled) setQuoting(false);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(handle);
      if (retry) clearTimeout(retry);
    };
  }, [lines, orderDiscount, online, store?.deviceId, store?.hubId, store?.storeId, quoteRetry]);
  const cartDiscountPct = maxDiscountPctInCart(lines, orderDiscount);
  const needsDiscountApproval = store ? cartDiscountPct > store.discountApprovalThresholdPct : false;
  const myOpen = assists.filter((a) => a.cashierId === cashier?.id && (a.status === 'open' || a.status === 'in_progress')).length;
  const myResolved = assists.filter((a) => a.cashierId === cashier?.id && a.status === 'resolved').length;

  const addSkuLine = (p: PosProduct, choice: { saleUnit: string; unitPrice: number; saleWeightKg?: number }) => {
    setLines((cur) => {
      const key = lineKey({ product: p, saleUnit: choice.saleUnit });
      const i = cur.findIndex((l) => lineKey(l) === key);
      if (i >= 0) {
        const n = [...cur];
        const existing = n[i];
        const nextQty = existing.qty + 1;
        const registered = Number(p.cartonWeight) || 0;
        n[i] = {
          ...existing,
          qty: nextQty,
          unitPrice: choice.unitPrice,
          saleWeightKg:
            choice.saleUnit === 'Carton'
              ? (Number(existing.saleWeightKg) || 0) +
                (Number(choice.saleWeightKg) || registered || 0)
              : undefined,
        };
        return n;
      }
      return [...cur, { product: p, qty: 1, discount: 0, ...choice }];
    });
    setPicking(null);
    setMobileView('cart');
  };
  const setQty = (key: string, qty: number) =>
    setLines((cur) => {
      const target = cur.find((l) => lineKey(l) === key);
      const nextQty =
        target?.saleUnit === 'Carton' ? snapCartonQty(qty) : qty;
      return nextQty <= 0
        ? cur.filter((l) => lineKey(l) !== key)
        : cur.map((l) => {
            if (lineKey(l) !== key) return l;
            if (l.saleUnit === 'Carton') {
              const registered = Number(l.product.cartonWeight) || 0;
              const perCarton =
                l.qty > 0 && Number(l.saleWeightKg) > 0
                  ? Number(l.saleWeightKg) / l.qty
                  : registered;
              return {
                ...l,
                qty: nextQty,
                saleWeightKg:
                  perCarton > 0
                    ? Math.round(perCarton * nextQty * 100) / 100
                    : l.saleWeightKg,
              };
            }
            return { ...l, qty: nextQty };
          });
    });
  const setLineWeight = (key: string, saleWeightKg: number) =>
    setLines((cur) =>
      cur.map((l) => (lineKey(l) === key ? { ...l, saleWeightKg } : l)),
    );
  const removeLine = (key: string) => setLines((cur) => cur.filter((l) => lineKey(l) !== key));
  const clearCart = () => { sessionStorage.removeItem(draftKey); setLines([]); setCustomer(null); setOrderDiscount(0); setDiscountApproved(false); };

  const applyDiscount = (targetId: string | 'cart', amount: number) => {
    const cap = store?.maxDiscountPct ?? 100;
    if (targetId === 'cart') {
      const base = lines.reduce((s2, l) => s2 + lineTotal(l), 0);
      setOrderDiscount(Math.min(Math.max(0, amount), pctToAmount(base, cap)));
    } else {
      setLines((cur) => cur.map((l) => {
        if (lineKey(l) !== targetId) return l;
        const base = (l.unitPrice || l.product.price) * l.qty;
        return { ...l, discount: Math.min(Math.max(0, amount), pctToAmount(base, cap)) };
      }));
    }
    setDiscountApproved(false);
    setDiscountFor(null);
  };

  const beginPayment = (selectedCustomer = customer) => {
    if (needsDiscountApproval && !discountApproved) { setDiscountGate(true); return; }
    if (v2Options) {
      setCheckoutCart({ clientSaleId: newSaleId(saleRefPrefix(store!.deviceId)), customerId: selectedCustomer!.id, customerName: selectedCustomer!.name,
        hubId: store!.hubId || store!.storeId, deviceId: store!.deviceId, shiftId: shift?.id, total,
        orderDiscount, lines: toSaleLines(lines).map(line => ({
          productId: line.productId,
          qty: line.qty,
          saleUnit: line.saleUnit,
          discount: line.discount,
          ...(line.saleUnit === 'Carton' && Number(line.saleWeightKg) > 0
            ? { saleWeightKg: Number(line.saleWeightKg) }
            : {}),
        })) });
      setActiveCheckout(null); setShowCheckout(true);
    } else toast.error('Checkout settings are unavailable. Use Retry to reload them.');
  };
  const startCheckout = () => {
    if (!online) { toast.error('Connect to validate stock and continue to payment.'); return; }
    const missingWeight = lines.some(
      (l) => l.saleUnit === 'Carton' && !(Number(l.saleWeightKg) > 0),
    );
    if (missingWeight) {
      toast.error('Enter weighed kg for every Carton line before checkout.');
      return;
    }
    if (!customer) { setCustomerIntent('checkout'); setShowCustomers(true); return; }
    beginPayment();
  };

  // A checkout the server made but whose reply never arrived. It holds stock, so this
  // cart's price check fails until it is recovered: recovery never waits on the price check.
  // Read from storage on each render; hidden while the checkout sheet is open.
  const [recovering, setRecovering] = useState(false);
  const recoveringRef = useRef(false);
  const unfinished = store?.deviceId && !showCheckout ? pendingCheckout(store.deviceId) : null;
  const recoverEarlier = async (quiet: boolean) => {
    const deviceId = store?.deviceId;
    if (!deviceId || recoveringRef.current) return;
    recoveringRef.current = true; setRecovering(true);
    const saved = pendingCheckout(deviceId);
    try {
      const row = await recoverPendingCheckout(deviceId);
      if (!row) return;
      // Clear the cart only when it is the one that was checked out.
      const cartLines = toSaleLines(lines).map(line => ({
        productId: line.productId, qty: line.qty, saleUnit: line.saleUnit, discount: line.discount,
        ...(line.saleUnit === 'Carton' && Number(line.saleWeightKg) > 0 ? { saleWeightKg: Number(line.saleWeightKg) } : {}),
      }));
      if (saved && saved.customerId === customer?.id && JSON.stringify(saved.lines) === JSON.stringify(cartLines)) clearCart();
      setCheckoutCart(undefined); setActiveCheckout(row); setShowCheckout(true);
      toast.info('This checkout was already started. Choose how the customer is paying.');
    } catch (error) {
      if (!quiet) toast.error(error instanceof Error ? error.message : 'Could not recover the earlier checkout');
    } finally { recoveringRef.current = false; setRecovering(false); }
  };
  const unfinishedId = typeof unfinished?.clientSaleId === 'string' ? unfinished.clientSaleId : null;
  useEffect(() => {
    if (!online || !unfinishedId || showCheckout) return;
    const handle = setTimeout(() => void recoverEarlier(true), 500);
    return () => clearTimeout(handle);
  }, [online, unfinishedId]); // eslint-disable-line react-hooks/exhaustive-deps
  const authoriseDiscount = async (username: string, pin: string) => {
    // Staff synced from the server carry no PIN, so the supervisor is checked on the server.
    if (!online) { toast.error('Connect to the network to approve this discount.'); return; }
    let approval: SupervisorApproval;
    try { approval = await verifySupervisor({ username, pin }); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Could not check that supervisor'); return; }
    if (!approval.canApproveDiscount) { toast.error(`${approval.approver.name} cannot approve discounts`); return; }
    setDiscountApproved(true);
    setDiscountGate(false);
    if (v2Options) {
      setCheckoutCart({ clientSaleId: newSaleId(saleRefPrefix(store!.deviceId)), customerId: customer!.id, customerName: customer!.name,
        hubId: store!.hubId || store!.storeId, deviceId: store!.deviceId, shiftId: shift?.id, total, orderDiscount,
        lines: toSaleLines(lines).map(line => ({
          productId: line.productId,
          qty: line.qty,
          saleUnit: line.saleUnit,
          discount: line.discount,
          ...(line.saleUnit === 'Carton' && Number(line.saleWeightKg) > 0
            ? { saleWeightKg: Number(line.saleWeightKg) }
            : {}),
        })) });
      setActiveCheckout(null); setShowCheckout(true);
    } else toast.error('Checkout settings are unavailable. Use Retry to reload them.');
    toast.success(`Discount authorised by ${approval.approver.name}`);
  };

  const rememberTransfer = (transfer: PosTransfer) => {
    setTransfers((current) => {
      const next = [transfer, ...current.filter((row) => row.clientSaleId !== transfer.clientSaleId)];
      return next;
    });
  };

  const settleTransfer = async (transfer: PosTransfer, notify = true) => {
    if (transfer.status !== 'paid') {
      rememberTransfer(transfer);
      return;
    }
    if (settlingTransfers.current.has(transfer.clientSaleId)) return;
    settlingTransfers.current.add(transfer.clientSaleId);
    try {
      const recorded = confirmedTransferSale(transfer);
      if (recorded) {
        await cacheReceipt(recorded);
        if (recorded.deviceId === store?.deviceId) await recordSale(recorded);
        await refreshSyncState();
        void flushOutbox().then(refreshSyncState);
      }
      setTransfers((current) => current.filter((row) => row.clientSaleId !== transfer.clientSaleId));
      await refreshAvailability();
      if (notify && !sales.some(row => row.id === transfer.clientSaleId) && !notifiedTransfers.current.has(transfer.clientSaleId)) {
        notifiedTransfers.current.add(transfer.clientSaleId);
        toast.success(`Transfer received: ${recorded?.customerName || 'Customer'} · #${transfer.clientSaleId}`, recorded ? {
          duration: 10000,
          action: { label: 'View receipt', onClick: () => setLastSale(recorded) },
        } : { description: 'Receipt details are unavailable. Contact your manager.' });
      }
    } finally { settlingTransfers.current.delete(transfer.clientSaleId); }
  };

  const pullTransfer = async (transfer: PosTransfer, quiet: boolean) => {
    try {
      const next = await refreshPosTransfer(transfer.clientSaleId);
      const merged = { ...next, sale: next.sale?.posSale ? next.sale : transfer.sale };
      await settleTransfer(merged);
    } catch (err) {
      if (!quiet) toast.error(err instanceof Error ? err.message : 'Could not check this transfer');
    }
  };

  useEffect(() => {
    if (!online || !store?.deviceId) return;
    let cancelled = false;
    void listPosTransfers(store.deviceId).then((rows) => {
      if (!cancelled) {
        setTransfers(rows.filter(row => row.status !== 'paid'));
        // Recover confirmations received while the PWA was closed.
        void (async () => {
          for (const row of rows.filter(row => row.status === 'paid')) {
            if (cancelled) break;
            await settleTransfer(row, false);
          }
        })().catch(() => toast.error('Could not restore payment receipts. Reconnect to retry.'));
        const attemptKey = 'pos.transferAttempt.' + store.deviceId;
        try {
          const attempt = JSON.parse(sessionStorage.getItem(attemptKey) || 'null');
          if (attempt && rows.some(row => row.clientSaleId === attempt.sale?.id)) sessionStorage.removeItem(attemptKey);
        } catch { /* A corrupt draft never changes server payment state. */ }
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [online, store?.deviceId]);

  useEffect(() => {
    const waiting = transfers.filter((transfer) => ['initializing', 'awaiting', 'expired', 'review'].includes(transfer.status));
    if (!online || waiting.length === 0) return;
    const handle = setInterval(() => {
      waiting.forEach((transfer) => { void pullTransfer(transfer, true); });
    }, 120_000);
    return () => clearInterval(handle);
  }, [online, transfers]);

  const checkoutUpdated = async (row: Checkout) => {
    if (showCheckout && row.status === 'awaiting' && row.attempts.some(attempt => ['queued', 'pending', 'unknown', 'review'].includes(attempt.status))) {
      setActivity('awaiting-payment');
    }
    if (row.status !== 'completed' || !row.receipt) return;
    await cacheReceipt(row.receipt);
    if (row.receipt.deviceId === store?.deviceId) await recordSale(row.receipt);
    await refreshSyncState(); await refreshAvailability();
    if (!completedCheckouts.current.has(row.clientSaleId)) {
      completedCheckouts.current.add(row.clientSaleId);
      const receipt = row.receipt;
      if (liveConnected && ['provider', 'manual'].includes(receipt.receiptPayment?.confirmationSource ?? '')) return;
      toast.success(row.kind === 'repayment' ? 'Credit repayment recorded' : 'Checkout recorded', { duration: 10000, id: `payment:${receipt.id}`,
        action: { label: 'View receipt', onClick: () => { setShowCheckout(false); setLastSale(receipt); } } });
    }
  };

  const showReport = (kind: 'X' | 'Z') => {
    if (!shift) return;
    setReport({ data: buildReport(shift, sales), kind });
    if (kind !== 'Z') { setCloseReviews(null); return; }
    // Warn (never block) when this cashier still has payments under review.
    if (!online) { setCloseReviews('error'); return; }
    setCloseReviews('loading');
    void openPaymentReviews().then(page => setCloseReviews(ownOpenReviews(page.data, cashierId))).catch(() => setCloseReviews('error'));
  };

  const raiseAssist = async (d: { type: IssueType; note: string; urgent: boolean; attachCart: boolean }) => {
    if (!cashier || !store) return;
    const req = {
      id: newAssistId(store.deviceId), deviceId: store.deviceId, hubId: store.hubId || store.storeId, shiftId: shift?.id,
      cashierId: cashier.id, cashierName: cashier.name,
      type: d.type, urgent: d.urgent, note: d.note,
      context: d.attachCart && lines.length > 0
        ? { cartTotal: total, cartLines: lines.map((l) => ({ name: l.product.name, qty: l.qty, unit: l.product.unit })) }
        : undefined,
      status: 'open' as const, createdAt: new Date().toISOString(), syncState: 'pending' as const,
    };
    await saveAssist(req);
    await refreshSyncState();
    setShowHelp(false);
    toast.success('Supervisor notified' + (d.urgent ? ' — marked urgent' : ''));
  };

  const openSupervisor = () => {
    if (canFully(cashier?.role, 'sale.viewAll') && cashier) {
      setActingSupervisor(cashier.name);
    }
    router.push('/supervisor');
  };

  const holdCart = async () => {
    if (!cashier || lines.length === 0) return;
    const h: HeldSale = {
      id: `hold-${Date.now().toString(36)}`,
      label: customer?.name || `${cartCount(lines)} items · ${fmt(total)}`,
      lines: lines.map((l) => ({ productId: l.product.id, qty: l.qty, discount: l.discount, batchNumber: l.batchNumber, saleUnit: l.saleUnit, unitPrice: l.unitPrice })),
      customerId: customer?.id, customerName: customer?.name,
      cashierId: cashier.id, createdAt: new Date().toISOString(),
    };
    await saveHeld(h);
    clearCart();
    await refreshSyncState();
    toast.success('Cart held');
  };

  const resumeCart = async (h: HeldSale) => {
    const restored: CartLine[] = h.lines
      .map((l) => {
        const p = catalog.find((x) => x.id === l.productId);
        if (!p) return null;
        const saleUnit = l.saleUnit || p.unit;
        const unitPrice = saleUnit === 'Carton' ? p.cartonPrice || 0 : p.price;
        return { product: p, qty: l.qty, discount: l.discount, saleUnit, unitPrice };
      })
      .filter((x): x is CartLine => x !== null);
    setLines(restored);
    setCustomer(h.customerId ? customers.find((c) => c.id === h.customerId) || null : null);
    await deleteHeld(h.id);
    setShowHeld(false);
    await refreshSyncState();
    toast.success('Cart resumed');
  };

  if (!store || !cashier || !shift) return null;

  const MenuAction = ({ icon: Icon, label, onClick, badge, tone }: { icon: typeof Clock; label: string; onClick: () => void; badge?: number; tone?: 'warn' }) => (
    <button onClick={onClick} className={`flex h-11 w-full items-center gap-3 rounded-xl px-3 text-sm font-bold hover:bg-[var(--color-surface-2)] ${tone === 'warn' ? 'text-[var(--color-warn)]' : ''}`}>
      <Icon size={16} className="shrink-0" /><span className="flex-1 text-left">{label}</span>
      {!!badge && <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-black text-black">{badge}</span>}
      <ChevronRight size={14} className="text-[var(--color-ink-dim)]" />
    </button>
  );

  return (
    <div className="pos-shell flex h-[100dvh] flex-col bg-[var(--color-bg)]">
      <header className="pos-header relative z-30 flex shrink-0 items-center gap-3 px-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <SalesOsBrand compact />
          <span className="h-8 w-px shrink-0 bg-[var(--color-line)]" />
          <div className="min-w-0">
            <p className="max-w-32 truncate text-sm font-extrabold tracking-[-0.01em] sm:max-w-72">{store.storeName}</p>
            <p className="truncate text-xs text-[var(--color-ink-dim)]">{cashier.name.split(' (')[0]} <span className="mx-1 text-[var(--color-line-strong)]">/</span> Shift open</p>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          {liveEnabled && <details className="relative">
            <summary aria-label="Notifications" title="Notifications" className="top-action grid h-10 w-10 cursor-pointer list-none place-items-center rounded-[10px]"><Bell size={16} /></summary>
            <div className="absolute right-0 z-30 mt-2 w-64 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] p-3 shadow-lg">
              <button type="button" className="flex min-h-10 items-center gap-2 text-sm font-semibold" onClick={() => void toggleSound()}>
                {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
                {sound ? 'Mute notifications' : 'Enable notification sound'}
              </button>
              <PushToggle />
              <ul className="max-h-64 space-y-2 overflow-auto text-sm">
                {notices.map(notice => <li key={notice.id}>
                  {notice.kind === 'payment-confirmed' && notice.reference
                    ? <button className="min-h-9 text-left underline" onClick={() => router.push('/history/' + encodeURIComponent(notice.reference!))}>{notice.title} · View receipt</button>
                    : notice.kind === 'payment-review-rejected' && notice.reference
                      ? <button className="min-h-9 text-left underline" onClick={() => router.push('/history?review=' + encodeURIComponent(notice.reference!))}>{notice.title} · #{notice.reference} · Open sale</button>
                      : <>{notice.title}{notice.reference && REVIEW_ALERT_KINDS.includes(notice.kind) ? ` · #${notice.reference}` : ''}</>}
                  {notice.message && <p className="text-xs text-[var(--color-ink-dim)]">{notice.message}</p>}
                </li>)}
                {!notices.length && <li>No notifications yet</li>}
              </ul>
            </div>
          </details>}
          <button onClick={manualSync}
            className={`top-action inline-flex h-10 items-center gap-1.5 rounded-[10px] px-3 text-xs font-bold ${
              online ? 'border-[var(--color-line)] text-[var(--color-ink)]' : 'border-amber-500/40 bg-amber-500/10 text-[var(--color-warn)]'}`}>
            {syncing ? <Loader2 size={14} className="animate-spin" /> : online ? <Wifi size={14} className="text-[var(--color-brand)]" /> : <WifiOff size={14} />}
            <span>{online ? (pending > 0 ? 'Sync' : 'Online') : 'Offline'}</span>
            {pending > 0 && <span className="ml-0.5 rounded-full bg-amber-500 px-1.5 text-[10px] font-black text-black">{pending}</span>}
          </button>
          <button onClick={() => setShowHelp(true)} title="Ask a supervisor for help"
            className="top-action relative inline-flex h-10 items-center gap-1.5 rounded-[10px] px-3 text-xs font-bold text-[var(--color-ink-dim)] hover:text-[var(--color-ink)]">
            <LifeBuoy size={15} /><span className="hidden sm:inline">Help</span>
            {myOpen > 0 && <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-amber-500 px-1 text-[9px] font-black text-black">{myOpen}</span>}
          </button>
          <button onClick={() => router.push('/history')} title="Transactions" aria-label="Transactions"
            className="top-action inline-flex h-10 items-center gap-1.5 rounded-[10px] px-3 text-xs font-bold text-[var(--color-ink-dim)] hover:text-[var(--color-ink)]">
            <ReceiptIcon size={15} /><span className="hidden sm:inline">Transactions</span>
          </button>
          {canFully(cashier.role, 'sale.viewAll') && <button type="button" role="switch" aria-checked={false} onClick={openSupervisor} className="secondary-action inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] px-3 text-xs font-bold">
              <span aria-hidden="true" className="flex h-4 w-7 items-center rounded-full bg-[var(--color-line-strong)] p-0.5"><span className="h-3 w-3 rounded-full bg-white " /></span>
              Manager view
            </button>}
          <div className="hidden lg:block"><ThemeToggle compact /></div>
          <button onClick={() => setShowMore((v) => !v)} aria-label="More actions" aria-expanded={showMore} className="top-action inline-flex h-10 items-center gap-1.5 rounded-[10px] px-3 text-xs font-bold">
            <Menu size={16} /> <span className="hidden sm:inline">More</span>
          </button>
        </div>
        {showMore && (
          <div className="modal-shell absolute right-3 top-[4.2rem] z-50 w-72 space-y-1 rounded-[14px] p-2">
            <p className="px-3 py-2 text-xs text-[var(--color-ink-dim)]">{todayCount} sale{todayCount === 1 ? '' : 's'} today <span className="mx-1 text-[var(--color-line-strong)]">/</span> {roleLabel(cashier.role)}</p>
            <MenuAction icon={LifeBuoy} label="My help requests" onClick={() => { setShowMore(false); setShowMyRequests(true); }} badge={myOpen + myResolved} />
            <MenuAction icon={ReceiptIcon} label="Transactions" onClick={() => { setShowMore(false); router.push('/history'); }} />
            <MenuAction icon={FileText} label="Send updates to CRM" onClick={() => { setShowMore(false); void copyPayloadForCrm(); }} />
            <MenuAction icon={Clock} label="View shift totals" onClick={() => { setShowMore(false); showReport('X'); }} />
            <MenuAction icon={Check} label="Close my shift" onClick={() => { setShowMore(false); showReport('Z'); }} tone="warn" />
            {(can(cashier.role, 'settings.manage') || can(cashier.role, 'user.manage')) && (
              <MenuAction icon={Cog} label="POS settings" onClick={() => { setShowMore(false); router.push('/settings'); }} />
            )}
            <div className="flex items-center justify-between border-t border-[var(--color-line)] px-3 pt-2 text-xs font-bold text-[var(--color-ink-dim)]"><span>Appearance</span><ThemeToggle compact /></div>
            <MenuAction icon={LogOut} label="Sign out" onClick={() => { setShowMore(false); logout(); router.replace('/login'); }} />
          </div>
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        <section className={`catalog-pane min-w-0 flex-1 flex-col ${mobileView === 'products' ? 'flex' : 'hidden'} md:flex`}>
          <div className="flex items-end justify-between gap-3 px-4 pt-4 sm:px-5">
            <div>
              <h1 className="catalog-heading text-xl font-black sm:text-2xl">Choose products</h1>
              <p className="mt-0.5 text-sm text-[var(--color-ink-dim)]">Tap an item to add it to this sale.</p>
            </div>
            <span className="shrink-0 pb-1 text-xs text-[var(--color-ink-dim)]">{visible.length} products</span>
          </div>
          <div className="flex shrink-0 gap-2 px-4 pb-3 pt-4 sm:px-5">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-ink-dim)]" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search product or SKU…"
                className="search-control w-full rounded-[12px] pl-10 pr-3 text-sm outline-none" />
            </div>
          </div>
          <div className="category-strip flex shrink-0 gap-1 overflow-x-auto px-4 pb-3 sm:px-5">
            {categories.map((c) => (
              <button key={c} onClick={() => setCategory(c)} data-active={category === c}
                className="category-chip whitespace-nowrap rounded-[10px] px-3.5 text-xs font-bold">
                {c}
              </button>
            ))}
          </div>
          <div className="flex-1 overflow-y-auto px-4 pb-5 sm:px-5" onScroll={({ currentTarget }) => {
            if (currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 240) {
              setVisibleLimit(limit => limit < visible.length ? limit + CATALOG_PAGE_SIZE : limit);
            }
          }}>
            <div className="product-grid grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-4">
              {visible.slice(0, visibleLimit).map((p) => {
                const batches = (p.batches || []).filter((b) => b.quantityRemaining > 0);
                const low = (p.stock || 0) <= 0;
                return (
                  <button key={p.id} onClick={() => low ? toast.error('No available stock') : p.unit.toLowerCase().startsWith('carton') ? setPicking(p) : addSkuLine(p, { saleUnit: p.unit, unitPrice: p.price })}
                    className="product-card tap relative p-3.5 text-left sm:p-4">
                    <ProductPhoto key={p.imageUrl} url={p.imageUrl} />
                    <div className="relative">
                      <span className="product-add absolute right-0 top-0 grid h-8 w-8 place-items-center rounded-[10px]"><Plus size={16} /></span>
                      <p className="line-clamp-2 min-h-[2.6rem] pr-10 text-sm font-extrabold leading-[1.25] tracking-[-0.01em] sm:text-[15px]">{p.name}</p>
                      <p className="mt-1.5 text-xs text-[var(--color-ink-dim)]">{low ? 'Out of stock' : `${p.stock} ${p.unit} available`}</p>
                      <p className={`mt-2 text-lg font-black tracking-[-0.02em] ${low ? 'text-[var(--color-danger)]' : 'text-[var(--color-brand)]'}`}>{fmt(p.price)}</p>
                    </div>
                  </button>
                );
              })}
              {visible.length > visibleLimit && (
                <button className="secondary-action col-span-full" onClick={() => setVisibleLimit(limit => limit + CATALOG_PAGE_SIZE)}>Load more products</button>
              )}
              {visible.length === 0 && <p className="col-span-full py-10 text-center text-sm text-[var(--color-ink-dim)]">No products match.</p>}
            </div>
          </div>
        </section>

        <aside className={`cart-panel w-full shrink-0 flex-col md:flex md:w-[360px] xl:w-[410px] ${mobileView === 'cart' ? 'flex' : 'hidden'}`}>
          <div className="flex items-center justify-between border-b border-[var(--color-line)] px-4 py-3.5">
            <div className="flex items-center gap-2 text-base font-extrabold"><ShoppingCart size={18} /> Current sale <span className="text-xs font-semibold text-[var(--color-ink-dim)]">{cartCount(lines)} {cartCount(lines) === 1 ? 'item' : 'items'}</span></div>
            {lines.length > 0 && <button onClick={() => { if (window.confirm('Remove every item from this cart?')) clearCart(); }} className="text-xs font-bold text-[var(--color-danger)]">Remove all</button>}
          </div>

          <button onClick={() => setShowCustomers(true)}
            className="cart-customer mx-4 mt-4 flex items-center justify-between gap-2 rounded-[12px] px-3 text-xs font-extrabold">
            {customer ? <><span className="inline-flex min-w-0 items-center gap-2"><User size={16} className="shrink-0 text-[var(--color-brand)]" /><span className="truncate">{customer.name}</span></span><span className="text-[var(--color-brand)]">Change</span></> : <><span className="inline-flex items-center gap-2"><UserPlus size={16} className="text-[var(--color-brand)]" /> Add customer details</span><ChevronRight size={16} className="text-[var(--color-brand)]" /></>}
          </button>

          {v2Options && <div className="mx-4 mt-2 grid grid-cols-2 gap-2 text-xs font-bold">
            <button className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-[var(--color-line)]" onClick={() => router.push('/history?status=pending')}
              title={openReviews.length ? `${openReviews.length} waiting for payment review${rejectedReviews ? `, ${rejectedReviews} rejected` : ''}` : undefined}>
              Checkouts
              {openReviews.length > 0 && <span className={`rounded-full px-1.5 text-[10px] font-black ${rejectedReviews ? 'bg-red-500 text-white' : 'bg-amber-500 text-black'}`}>
                {openReviews.length}<span className="sr-only"> waiting for review{rejectedReviews ? `, ${rejectedReviews} rejected` : ''}</span>
              </span>}
            </button>
            <button className="min-h-11 rounded-lg border border-[var(--color-line)]" onClick={() => { if (customer) setRepayingCredit(true); else { setCustomerIntent('repay'); setShowCustomers(true); } }}>Repay credit</button>
          </div>}
          <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
            {lines.length === 0 && (
              <div className="px-6 py-16 text-center">
                <span className="mx-auto grid h-14 w-14 place-items-center rounded-[14px] border border-[var(--color-line)] bg-[var(--color-surface-2)]"><ShoppingCart size={24} className="text-[var(--color-ink-dim)]" /></span>
                <p className="mt-4 text-base font-extrabold">No items yet</p>
                <p className="mt-1 text-sm leading-5 text-[var(--color-ink-dim)]">Choose a product to begin this sale.</p>
                <button onClick={() => setMobileView('products')} className="primary-action mt-5 h-11 rounded-[10px] px-5 text-sm font-black md:hidden">Choose products</button>
              </div>
            )}
            {lines.map((l) => {
              const key = lineKey(l);
              return (
              <div key={key} className="cart-line animate-pop p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-extrabold leading-tight">{l.product.name}</p>
                    <p className="mt-1 text-xs text-[var(--color-ink-dim)]">{fmt(l.unitPrice)} / {l.saleUnit}</p>
                  </div>
                  <button onClick={() => removeLine(key)} aria-label={`Remove ${l.product.name}`} className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-[var(--color-ink-dim)] hover:bg-red-500/10 hover:text-[var(--color-danger)]"><Trash2 size={15} /></button>
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setQty(key, Math.max(0, l.qty - (l.saleUnit === 'Carton' ? 0.5 : 1)))}
                      aria-label={`Reduce ${l.product.name} quantity`}
                      className="grid h-9 w-9 place-items-center rounded-[9px] border border-[var(--color-line)] bg-[var(--color-surface)]"
                    >
                      <Minus size={14} />
                    </button>
                    <input
                      value={l.qty}
                      aria-label={`${l.product.name} quantity`}
                      type="number"
                      min={l.saleUnit === 'Carton' ? 0.5 : 0.01}
                      step={l.saleUnit === 'Carton' ? 0.5 : 0.01}
                      onChange={(e) => setQty(key, Math.max(0, Number(e.target.value) || 0))}
                      onBlur={(e) => {
                        if (l.saleUnit !== 'Carton') return;
                        setQty(key, Math.max(0, Number(e.target.value) || 0));
                      }}
                      className="h-9 w-12 rounded-[9px] border border-[var(--color-line)] bg-[var(--color-surface)] text-center text-sm font-bold outline-none"
                    />
                    <button
                      onClick={() => setQty(key, l.qty + (l.saleUnit === 'Carton' ? 0.5 : 1))}
                      aria-label={`Increase ${l.product.name} quantity`}
                      className="grid h-9 w-9 place-items-center rounded-[9px] border border-[var(--color-line)] bg-[var(--color-surface)]"
                    >
                      <Plus size={14} />
                    </button>
                  </div>
                  <div className="text-right">
                    <button onClick={() => setDiscountFor(key)}
                      className={`text-[10px] font-bold ${l.discount > 0 ? 'text-[var(--color-warn)]' : 'text-[var(--color-ink-dim)] hover:text-[var(--color-ink)]'}`}>
                      {l.discount > 0 ? `−${fmt(l.discount)} off` : '+ Discount'}
                    </button>
                    <p className="text-sm font-black">{fmt(lineTotal(l))}</p>
                  </div>
                </div>
                {l.saleUnit === 'Carton' && (
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <label className="text-[10px] font-bold uppercase text-[var(--color-ink-dim)]" htmlFor={`weight-${key}`}>
                      Weighed kg
                    </label>
                    <input
                      id={`weight-${key}`}
                      type="number"
                      min={0.01}
                      step="0.01"
                      value={l.saleWeightKg ?? ''}
                      onChange={(e) => setLineWeight(key, Number(e.target.value) || 0)}
                      className="h-8 w-24 rounded-[9px] border border-[var(--color-line)] bg-[var(--color-surface)] px-2 text-right text-xs font-bold outline-none"
                    />
                  </div>
                )}
              </div>
              );
            })}
          </div>

          <div className="cart-footer shrink-0 space-y-2.5 p-4">
            <div className="flex justify-between text-sm text-[var(--color-ink-dim)]"><span>Subtotal</span><span className="font-semibold text-[var(--color-ink)]">{fmt(subtotal)}</span></div>
            {totals.lineDiscount > 0 && <div className="flex justify-between text-xs text-[var(--color-warn)]"><span>Line discounts</span><span>−{fmt(totals.lineDiscount)}</span></div>}
            {totals.orderDiscount > 0 && <div className="flex justify-between text-xs text-[var(--color-warn)]"><span>Cart discount</span><span>−{fmt(totals.orderDiscount)}</span></div>}
            {lines.length > 0 && (
              <button onClick={() => setDiscountFor('cart')}
                className="w-full text-left text-[10px] font-bold text-[var(--color-ink-dim)] hover:text-[var(--color-ink)]">
                {orderDiscount > 0 ? 'Edit cart discount' : '+ Cart discount'}
              </button>
            )}
            {tax > 0 && !store.taxInclusive && (
              <div className="flex justify-between text-xs text-[var(--color-ink-dim)]">
                <span>{store.taxLabel || 'Tax'} {store.taxRatePct}%</span>
                <span>{fmt(tax)}</span>
              </div>
            )}
            {needsDiscountApproval && (
              <p className="flex items-center gap-1 text-[10px] font-bold text-[var(--color-warn)]">
                <ShieldCheck size={11} /> {Math.round(cartDiscountPct)}% discount needs supervisor approval
              </p>
            )}
            <div className="mt-2 flex items-end justify-between border-t border-[var(--color-line)] pt-3"><span className="pb-1 text-sm font-extrabold">Total</span><span className="text-3xl font-black tracking-[-0.04em] text-[var(--color-brand)]">{fmt(total)}</span></div>
              {optionsError && <p role="alert" className="mb-2 text-sm">{optionsError} <button onClick={() => setOptionsRetry(value => value + 1)} className="min-h-11 underline">Retry checkout settings</button></p>}
            <div className="flex gap-2">
            <button disabled={lines.length === 0} onClick={holdCart}
                className="secondary-action inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[10px] text-xs font-bold disabled:opacity-40">
                <PauseCircle size={14} /> Hold cart
              </button>
              <button onClick={() => setShowHeld(true)}
                className="secondary-action inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[10px] text-xs font-bold">
                <PlayCircle size={14} /> Held carts {held.length > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-black text-black">{held.length}</span>}
              </button>
            </div>
            {unfinished ? (
              <p role="alert" className="text-xs text-[var(--color-warn)]">The checkout for {String(unfinished.customerName || 'the last customer')} didn’t get a reply from the server. Recover it before starting another.</p>
            ) : lines.length > 0 && !quoting && quoteError ? (
              <p role="alert" className="text-xs text-[var(--color-warn)]">{quoteError}</p>
            ) : null}
            <button disabled={!online || (unfinished ? recovering : lines.length === 0 || quoting || !quote)}
              onClick={unfinished ? () => void recoverEarlier(false) : startCheckout}
              className="primary-action h-14 w-full rounded-[11px] text-base font-black disabled:opacity-40">
              {!online ? 'Connect to continue' : unfinished ? (recovering ? 'Recovering checkout…' : 'Recover earlier checkout')
                : quoting ? 'Checking price…' : lines.length > 0 && !quote ? 'Price check failed' : `Continue ${total > 0 ? fmt(total) : ''}`}
            </button>
          </div>
        </aside>
      </div>

      <nav className="mobile-switcher grid min-h-16 shrink-0 grid-cols-2 gap-2 border-t border-[var(--color-line)] p-2 pb-[max(.5rem,env(safe-area-inset-bottom))] md:hidden">
        <button onClick={() => setMobileView('products')} className={`inline-flex items-center justify-center gap-2 rounded-[10px] text-sm font-black ${mobileView === 'products' ? 'bg-[var(--color-ink)] text-[var(--color-ink-inverse)]' : 'text-[var(--color-ink-dim)]'}`}><Search size={17} /> Products</button>
        <button onClick={() => setMobileView('cart')} className={`inline-flex items-center justify-center gap-2 rounded-[10px] text-sm font-black ${mobileView === 'cart' ? 'bg-[var(--color-ink)] text-[var(--color-ink-inverse)]' : 'text-[var(--color-ink-dim)]'}`}><ShoppingCart size={17} /> Cart <span className={`rounded-full px-2 py-0.5 text-[11px] ${mobileView === 'cart' ? 'bg-[var(--color-ink-inverse)]/10' : 'bg-[var(--color-surface-2)] text-[var(--color-ink)]'}`}>{cartCount(lines)}</span></button>
      </nav>

      {discountFor && (
        <DiscountModal
          label={discountFor === 'cart' ? 'Cart discount' : lines.find((l) => lineKey(l) === discountFor)?.product.name || ''}
          base={discountFor === 'cart' ? lines.reduce((a, l) => a + lineTotal(l), 0) : (() => { const l = lines.find((x) => lineKey(x) === discountFor); return l ? (l.unitPrice || l.product.price) * l.qty : 0; })()}
          current={discountFor === 'cart' ? orderDiscount : (lines.find((l) => lineKey(l) === discountFor)?.discount || 0)}
          maxPct={store.maxDiscountPct ?? 50}
          approvalPct={store.discountApprovalThresholdPct ?? 10}
          onClose={() => setDiscountFor(null)}
          onApply={(amt) => applyDiscount(discountFor, amt)} />
      )}
      {discountGate && (
        <PinGate title="Approve discount"
          note={`This cart carries a ${Math.round(cartDiscountPct)}% discount, above the ${store.discountApprovalThresholdPct}% limit. A supervisor must authorise it.`}
          onCancel={() => setDiscountGate(false)} onVerify={authoriseDiscount} />
      )}
      {showCustomers && (
        <CustomerModal
          hubId={store.hubId || store.storeId}
          customers={customers}
          onPick={(c) => { setCustomer(c); setShowCustomers(false); const intent = customerIntent; setCustomerIntent(null); if (intent === 'checkout') beginPayment(c); if (intent === 'repay') setRepayingCredit(true); }}
          onClear={() => { setCustomer(null); setShowCustomers(false); }}
          onClose={() => { setShowCustomers(false); setCustomerIntent(null); }}
        />
      )}
      {showCheckout && v2Options && <CheckoutModal key={activeCheckout?.id || String(checkoutCart?.clientSaleId)} cart={checkoutCart} checkout={activeCheckout} options={v2Options}
        onCreated={(row) => { if (row.kind === 'sale') clearCart(); }} onUpdate={checkoutUpdated}
        onClose={() => { setShowCheckout(false); setActiveCheckout(null); }} />}
      {repayingCredit && customer && <RepayCreditModal customerId={customer.id} customerName={customer.name} deviceId={store.deviceId} shiftId={shift?.id}
        onClose={() => setRepayingCredit(false)} onCreated={(row) => { setRepayingCredit(false); setActiveCheckout(row); setCheckoutCart(undefined); setShowCheckout(true); }} />}
      {picking && <UnitPicker product={picking} onClose={() => setPicking(null)} onAdd={(choice) => addSkuLine(picking, choice)} />}


      {report && (
        <ReportModal report={report.data} store={store} kind={report.kind} openReviews={closeReviews}
          onClose={() => setReport(null)}
          onConfirmClose={async (counted) => {
            await closeShift(counted);
            setReport(null);
            router.replace('/login');
          }} />
      )}
      {showHeld && (
        <HeldModal
          held={held}
          onResume={resumeCart}
          onClose={() => setShowHeld(false)}
          onDiscard={async (id) => { await deleteHeld(id); await refreshSyncState(); toast.info('Held cart discarded'); }}
        />
      )}

      {showHelp && (
        <RequestHelpModal cartTotal={total}
          cartLines={lines.map((l) => ({ name: l.product.name, qty: l.qty, unit: l.product.unit }))}
          onClose={() => setShowHelp(false)} onSubmit={raiseAssist} />
      )}
      {showMyRequests && (
        <MyRequests mine={assists.filter((a) => a.cashierId === cashier.id).sort((x, y) => y.createdAt.localeCompare(x.createdAt))}
          onClose={() => setShowMyRequests(false)} />
      )}
    </div>
  );
}

function ProductPhoto({ url }: { url?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="mb-2 grid h-20 place-items-center overflow-hidden rounded-lg border border-[var(--color-line)]">
      {url && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-20 w-full object-cover" onError={() => setFailed(true)} />
      ) : (
        <ShoppingCart aria-hidden size={20} className="text-[var(--color-ink-dim)] opacity-50" />
      )}
    </div>
  );
}
