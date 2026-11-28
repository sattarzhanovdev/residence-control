// Оплата счёта: открываем страницу банка (сейчас — демо) и ждём подтверждения
import * as WebBrowser from 'expo-web-browser';
import { api } from './api';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function payInvoice(invoiceId: number): Promise<'paid' | 'cancelled' | 'pending'> {
  const { providers } = await api.config();
  const provider = providers.find((p) => p.id === 'mbank') || providers.find((p) => p.id === 'demo');
  if (!provider) throw new Error('Оплата пока недоступна');
  const { paymentId, action } = await api.pay(invoiceId, provider.id);
  if (action.url) await WebBrowser.openBrowserAsync(action.url, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET });
  for (let i = 0; i < 10; i++) {
    const st = await api.payment(paymentId);
    if (st.status === 'succeeded') return 'paid';
    if (st.status !== 'pending') return 'cancelled';
    await sleep(1500);
  }
  return 'pending';
}
