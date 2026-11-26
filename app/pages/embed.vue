<script setup>
useHead({
  title: 'Interactive 3D LLM Benchmark Chart (Embed)',
  meta: [
    { name: 'robots', content: 'noindex, nofollow' }
  ]
});
</script>

<template>
  <main class="chart-hero">
    <ClientOnly>
      <ModelChart :embed-mode="true" :show-scroll-cta="false" />
    </ClientOnly>
  </main>
</template>
