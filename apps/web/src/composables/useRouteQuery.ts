import { computed, type WritableComputedRef } from "vue";
import { useRoute, useRouter } from "vue-router";

// État d'interface (filtre, recherche, tri, période) conservé dans l'URL: un lien partage exactement la même vue,
// et un rechargement ou le bouton "précédent" ne la perdent pas. La valeur par défaut n'apparaît pas dans l'URL.
export function useRouteQuery<T extends string = string>(key: string, fallback: T, allowed?: readonly T[]): WritableComputedRef<T> {
  const route = useRoute();
  const router = useRouter();
  return computed({
    get: () => {
      const v = route.query[key];
      return typeof v === "string" && (!allowed || (allowed as readonly string[]).includes(v)) ? (v as T) : fallback;
    },
    set: (v: T) => {
      const query = { ...route.query };
      if (v === fallback || v === "") delete query[key];
      else query[key] = v;
      router.replace({ query });
    },
  });
}

export type SortDir = "asc" | "desc";

// Tri par colonne: "clé:sens" dans l'URL. Un clic sur la colonne active inverse le sens.
export function useSort<K extends string>(keys: readonly K[], fallbackKey: K, fallbackDir: SortDir, param = "sort") {
  const raw = useRouteQuery<string>(param, `${fallbackKey}:${fallbackDir}`);
  const state = computed(() => {
    const [k, d] = raw.value.split(":");
    const key = (keys as readonly string[]).includes(k!) ? (k as K) : fallbackKey;
    return { key, dir: (d === "asc" || d === "desc" ? d : fallbackDir) as SortDir };
  });
  function toggle(k: K, firstDir: SortDir = "desc") {
    raw.value = state.value.key === k ? `${k}:${state.value.dir === "asc" ? "desc" : "asc"}` : `${k}:${firstDir}`;
  }
  return { state, toggle };
}
