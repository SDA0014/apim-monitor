<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import { api } from "../lib/api";
import { connectionId } from "../lib/connection";

defineProps<{ statusDot?: string; statusTitle?: string }>();

const router = useRouter();
const { data } = useQuery({ queryKey: ["connections"], queryFn: api.connections });

watch(
  data,
  (list) => {
    if (!list) return;
    if (list.length) {
      if (!list.some((c) => c.id === connectionId.value)) connectionId.value = list[0]!.id;
    } else if (connectionId.value) {
      connectionId.value = "";
    }
  },
  { immediate: true },
);

function onChange() {
  router.push("/");
}
</script>

<template>
  <div v-if="data?.length" class="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors hover:bg-slate-100 dark:hover:bg-slate-800/80" :title="statusTitle">
    <span v-if="statusDot" class="h-2 w-2 shrink-0 rounded-full" :class="statusDot" aria-hidden="true" />
    <select
      v-model="connectionId"
      aria-label="Connexion active"
      class="w-full max-w-[130px] cursor-pointer truncate bg-transparent pr-1 text-xs font-medium text-slate-700 focus:outline-none sm:max-w-44 dark:text-slate-200"
      @change="onChange"
    >
      <option v-for="c in data" :key="c.id" :value="c.id" class="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100">
        {{ c.name }}
      </option>
    </select>
  </div>
  <RouterLink
    v-else
    to="/admin"
    class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
  >
    <span class="h-2 w-2 shrink-0 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
    Aucune connexion
  </RouterLink>
</template>
