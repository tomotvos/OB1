<script lang="ts">
	import { goto } from '$app/navigation';

	let key = $state('');
	let loading = $state(false);
	let errorMessage = $state('');

	async function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		loading = true;
		errorMessage = '';

		const res = await fetch('/signin', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ key: key.trim() }),
		});

		if (res.ok) {
			await goto('/');
		} else {
			errorMessage = 'Invalid access key';
			loading = false;
		}
	}
</script>

<div class="max-w-md mx-auto px-6 py-16">
	<div class="bg-bg-card border border-white/10 rounded-2xl p-8">
		<h1 class="text-2xl font-semibold mb-8">Open Brain</h1>

		<form class="space-y-4" onsubmit={handleSubmit}>
			<div>
				<label class="text-sm text-text-muted" for="key">Access Key</label>
				<input
					id="key"
					type="password"
					bind:value={key}
					placeholder="••••••••"
					autocomplete="current-password"
					required
					class="mt-2 w-full bg-bg-elevated border border-white/10 rounded-lg px-3 py-2 focus:outline-none focus:border-primary"
				/>
			</div>

			{#if errorMessage}
				<div class="text-sm text-red-400">{errorMessage}</div>
			{/if}

			<button
				type="submit"
				disabled={loading}
				class="w-full py-2.5 rounded-lg bg-primary hover:bg-primary-light disabled:opacity-60 text-white font-medium"
			>
				{loading ? 'Signing in...' : 'Sign in'}
			</button>
		</form>
	</div>
</div>
