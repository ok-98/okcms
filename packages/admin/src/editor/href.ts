/** Only these link targets are rendered clickable; anything else (javascript:, data:…) is neutralized. */
export const isSafeHref = (href: string) => /^(https?:|mailto:|tel:|\/|#|\.{1,2}\/|[^:]*$)/i.test(href.trim());
