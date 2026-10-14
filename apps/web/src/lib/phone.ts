/**
 * Utilidades de telefono para WhatsApp.
 *
 * El numero se guarda en `customers.phone` con el indicativo y el `+`
 * (ej. `+573001234567`). Para los enlaces `wa.me` y la Cloud API se necesita
 * solo digitos, sin `+` ni separadores.
 */

export function digitsOnly(phone: string | null | undefined): string {
  return (phone ?? '').replace(/\D/g, '');
}

/**
 * Enlace `wa.me`: abre el chat con ese numero (si se conoce) y el texto
 * prellenado. Sin numero abre el selector de contactos de WhatsApp.
 */
export function whatsappLink(phone: string | null | undefined, text: string): string {
  const digits = digitsOnly(phone);
  const query = `?text=${encodeURIComponent(text)}`;
  return digits ? `https://wa.me/${digits}${query}` : `https://wa.me/${query}`;
}
