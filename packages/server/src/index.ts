import { createServerContext } from './app.js';
import { ENV_CONFIG } from './config.js';

async function main() {
  const ctx = await createServerContext();
  await ctx.feishuBot.start();

  await ctx.app.listen({
    port: ENV_CONFIG.port,
    host: ENV_CONFIG.host,
  });

  console.log(`\n  Agent-SDLC 工作台已启动`);
  console.log(`  Web 地址: http://localhost:${ENV_CONFIG.port}`);
  console.log(`  飞书模式: ${ctx.feishuBot.isConfigured() ? 'WebSocket 长连接实时接入' : '未配置凭据（已启用内置群聊/卡片模拟器）'}\n`);
}

main().catch((err) => {
  console.error('Failed to start Agent-SDLC server:', err);
  process.exit(1);
});
