<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { watch } from "vue";
import { useRouter } from "vue-router";
import { api } from "../lib/api";
import { connectionId } from "../lib/connection";

defineProps<{ statusDot?: string; statusTitle?: string }>();

const router = useRouter();
const { data } = useQuery({ queryKey: ["connections"], queryFn: api.connections });

watch(data, (list) => {
  if (list?.length && !list.some((c) => c.id === connectionId.value)) connectionId.value = list[0]!.id;
});

function onChange() {
  router.push("/");
}
</script>

<template>
  <div class="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors hover:bg-slate-100 dark:hover:bg-slate-800/80" :title="statusTitle">
    <span v-if="statusDot" class="h-2 w-2 shrink-0 rounded-full" :class="statusDot" aria-hidden="true" />
    <select
      v-model="connectionId"
      aria-label="Connexion active"
      class="max-w-44 cursor-pointer bg-transparent pr-1 text-xs font-medium text-slate-700 focus:outline-none dark:text-slate-200"
      @change="onChange"
    >
      <option v-for="c in data" :key="c.id" :value="c.id" class="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100">
        {{ c.name }}
      </option>
    </select>
  </div>
</template>
