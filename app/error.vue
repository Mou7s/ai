<script setup>
const props = defineProps({
  error: {
    type: Object,
    default: () => ({ statusCode: 404, statusMessage: 'Page not found' })
  }
});

useHead({
  title: 'Page Not Found · AI Model Benchmark',
  meta: [
    { name: 'robots', content: 'noindex, nofollow' }
  ]
});
</script>

<template>
  <main class="error-page">
    <section class="error-card">
      <p class="error-code">{{ props.error?.statusCode || 404 }}</p>
      <h1>Page Not Found</h1>
      <p class="error-message">
        {{ props.error?.statusMessage || 'The requested page or model benchmark could not be found.' }}
      </p>
      <div class="error-actions">
        <NuxtLink to="/" class="btn-primary">Back to 3D LLM Benchmark</NuxtLink>
        <NuxtLink to="/pareto" class="btn-secondary">Explore Pareto Frontier</NuxtLink>
        <NuxtLink to="/open-weights" class="btn-secondary">Open-Weights Models</NuxtLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.error-page {
  min-height: 100dvh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.error-card {
  max-width: 480px;
  width: 100%;
  text-align: center;
  padding: 40px 32px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface);
}
.error-code {
  margin: 0 0 8px;
  font-size: 48px;
  font-weight: 700;
  color: var(--accent);
  line-height: 1;
}
.error-card h1 {
  margin: 0 0 12px;
  font-size: 24px;
  color: var(--heading);
}
.error-message {
  margin: 0 0 24px;
  color: var(--muted);
  line-height: 1.6;
}
.error-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 10px;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  padding: 9px 16px;
  border-radius: 8px;
  text-decoration: none;
  font-size: 14px;
  font-weight: 500;
}
.btn-primary {
  background: var(--accent);
  color: #ffffff;
}
.btn-primary:hover {
  opacity: 0.92;
}
.btn-secondary {
  border: 1px solid var(--border);
  color: var(--text);
  background: var(--bg);
}
.btn-secondary:hover {
  border-color: var(--accent);
  color: var(--accent);
}
</style>
