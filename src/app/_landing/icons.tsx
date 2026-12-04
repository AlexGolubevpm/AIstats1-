// The landing's few icons: one stroke weight, drawn with the signature gradient where the CSS asks for it.
const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;
export const Arrow = () => <svg width="16" height="16" viewBox="0 0 24 24" {...S} strokeWidth={2} aria-hidden><path d="M5 12h14M13 6l6 6-6 6" /></svg>;
export const IconTelegram = () => <svg width="20" height="20" viewBox="0 0 24 24" {...S} aria-hidden><path d="M21 4 3 11l6 2.5M21 4l-3.5 15.5L9 13.5M21 4 9 13.5m0 0V19l3.2-3.2" /></svg>;
export const IconMail = () => <svg width="20" height="20" viewBox="0 0 24 24" {...S} aria-hidden><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m4 7.5 8 6 8-6" /></svg>;
export const IconBrief = () => <svg width="20" height="20" viewBox="0 0 24 24" {...S} aria-hidden><path d="M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" /><path d="M9 12h6M9 16h4M14 3v5h5" /></svg>;
export const IconChat = () => <svg width="20" height="20" viewBox="0 0 24 24" {...S} aria-hidden><path d="M4 6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-5l-5 4v-4a3 3 0 0 1-3-3z" /><path d="M8.5 9h7M8.5 12.5h4" /></svg>;
export const IconClose = () => <svg width="18" height="18" viewBox="0 0 24 24" {...S} strokeWidth={2} aria-hidden><path d="M6 6l12 12M18 6 6 18" /></svg>;
export const IconCheck = () => <svg viewBox="0 0 24 24" {...S} strokeWidth={2.2} aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
export const IconUpload = () => <svg width="22" height="22" viewBox="0 0 24 24" {...S} aria-hidden><path d="M12 16V4m0 0-4 4m4-4 4 4M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>;
