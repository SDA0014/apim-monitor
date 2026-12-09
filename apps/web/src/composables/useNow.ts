import { onBeforeUnmount, onMounted, ref } from "vue";

// Horloge réactive: sert à afficher "il y a 12 s" sans recalculer à la main.
export function useNow(intervalMs = 1000) {
  const now = ref(Date.now());
  let timer: ReturnType<typeof setInterval> | undefined;
  onMounted(() => (timer = setInterval(() => (now.value = Date.now()), intervalMs)));
  onBeforeUnmount(() => clearInterval(timer));
  return now;
}
