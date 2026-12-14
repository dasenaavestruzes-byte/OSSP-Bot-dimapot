const fs = require('node:fs');
const path = require('node:path');

const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType
} = require('discord.js');

const CATEGORY_ID = '1582135430088761506';
const PANEL_CHANNEL_ID = '1582056655321956452';
const DATA_FILE = path.join(__dirname, 'cooldowns.json');

const DAY = 24 * 60 * 60 * 1000;

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

const queues = new Map();

let cooldownData = {
  cooldownDays: 4,
  cooldowns: {}
};

function loadCooldowns() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));

      cooldownData.cooldownDays =
        Number.isInteger(data.cooldownDays) &&
        data.cooldownDays >= 0
          ? data.cooldownDays
          : 4;

      cooldownData.cooldowns = data.cooldowns || {};
    }
  } catch (error) {
    console.error('Erro ao carregar cooldowns:', error);
  }
}

function saveCooldowns() {
  try {
    fs.writeFileSync(
      DATA_FILE,
      JSON.stringify(cooldownData, null, 2)
    );
  } catch (error) {
    console.error('Erro ao salvar cooldowns:', error);
  }
}

function getCooldownRemaining(guildId, userId) {
  const startedAt = cooldownData.cooldowns[guildId]?.[userId];

  if (!startedAt || cooldownData.cooldownDays === 0) {
    return 0;
  }

  const expiresAt =
    startedAt + cooldownData.cooldownDays * DAY;

  return Math.max(0, expiresAt - Date.now());
}

function formatTime(ms) {
  const totalMinutes = Math.ceil(ms / 60000);

  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  const parts = [];

  if (days > 0) parts.push(`${days} dia(s)`);
  if (hours > 0) parts.push(`${hours} hora(s)`);
  if (minutes > 0) parts.push(`${minutes} minuto(s)`);

  return parts.length ? parts.join(', ') : 'menos de 1 minuto';
}

function getQueue(guildId) {
  if (!queues.has(guildId)) {
    queues.set(guildId, {
      players: [],
      current: null,
      currentTicketId: null,
      open: true,
      channelId: null,
      messageId: null,
      testers: []
    });
  }

  return queues.get(guildId);
}

function registerTester(queue, userId) {
  if (!queue.testers.includes(userId)) {
    queue.testers.push(userId);
  }
}

function isAdmin(interaction) {
  return interaction.memberPermissions?.has(
    PermissionFlagsBits.ManageGuild
  );
}

function hasTesterRole(interaction) {
  const testerRole = interaction.guild.roles.cache.find(
    role => role.name.toLowerCase() === 'tester'
  );

  return testerRole &&
    interaction.member.roles.cache.has(testerRole.id);
}

function createPanel(queue) {
  const testerList = queue.testers.length
    ? queue.testers.map(id => `🛡️ <@${id}>`).join('\n')
    : 'Nenhum tester registrado ainda.';

  const embed = new EmbedBuilder()
    .setColor(queue.open ? 0x2ecc71 : 0xe74c3c)
    .setTitle('⚔️ OSSP | DIMAPOT TEST QUEUE')
    .setDescription(
      queue.open
        ? 'Entre na fila para solicitar seu teste DimaPot!'
        : '🔒 Esta fila está fechada.'
    )
    .addFields(
      {
        name: '📊 Jogadores na fila',
        value: `**${queue.players.length}**`,
        inline: true
      },
      {
        name: '📌 Status',
        value: queue.open ? '**OPEN**' : '**CLOSED**',
        inline: true
      },
      {
        name: '🎯 Jogador atual',
        value: queue.current ? `<@${queue.current}>` : 'Ninguém',
        inline: false
      },
      {
        name: '👥 Lista de espera',
        value: queue.players.length
          ? queue.players.map((id, index) =>
              `\`${index + 1}.\` <@${id}>`
            ).join('\n')
          : 'A fila está vazia.',
        inline: false
      },
      {
        name: '🛡️ Testers',
        value: testerList.slice(0, 1024),
        inline: false
      }
    )
    .setFooter({ text: 'OSSP • DimaPot Testing System' })
    .setTimestamp();

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('dimapot_join')
      .setLabel('ENTRAR NA FILA')
      .setEmoji('➕')
      .setStyle(ButtonStyle.Success)
      .setDisabled(!queue.open),

    new ButtonBuilder()
      .setCustomId('dimapot_leave')
      .setLabel('SAIR DA FILA')
      .setEmoji('➖')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(!queue.open)
  );

  return { embeds: [embed], components: [buttons] };
}

async function updatePanel(guild, queue) {
  if (!queue.channelId || !queue.messageId) return;

  try {
    const channel = await guild.channels.fetch(queue.channelId);
    if (!channel) return;

    const message = await channel.messages.fetch(queue.messageId);
    await message.edit(createPanel(queue));
  } catch (error) {
    console.log('Erro ao atualizar painel:', error.message);
  }
}

async function createTicket(guild, playerId, testerId) {
  const category = await guild.channels.fetch(CATEGORY_ID);

  if (!category || category.type !== ChannelType.GuildCategory) {
    throw new Error('A categoria de tickets DimaPot não foi encontrada.');
  }

  const player = await guild.members.fetch(playerId);
  const tester = await guild.members.fetch(testerId);

  const safeName = player.user.username
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 30);

  const ticket = await guild.channels.create({
    name: `test-dimapot-${safeName}`,
    type: ChannelType.GuildText,
    parent: category.id,
    topic: `Teste DimaPot | Jogador: ${player.user.tag}`,
    permissionOverwrites: [
      {
        id: guild.id,
        deny: [PermissionFlagsBits.ViewChannel]
      },
      {
        id: player.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory
        ]
      },
      {
        id: tester.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory
        ]
      },
      {
        id: client.user.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageChannels
        ]
      }
    ]
  });

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('⚔️ OSSP | DIMAPOT TEST')
    .setDescription(
      `Bem-vindo ao seu teste DimaPot, <@${playerId}>!\n\n` +
      `**Jogador:** <@${playerId}>\n` +
      `**Tester:** <@${testerId}>\n\n` +
      'Aguarde as instruções do tester.'
    )
    .setFooter({ text: 'OSSP • DimaPot Testing System' })
    .setTimestamp();

  await ticket.send({
    content: `<@${playerId}> <@${testerId}>`,
    embeds: [embed]
  });

  return ticket;
}

async function archiveCurrentTicket(guild, queue) {
  if (!queue.currentTicketId) return;

  try {
    const ticket = await guild.channels.fetch(queue.currentTicketId);

    if (ticket) {
      await ticket.setName(`closed-${ticket.name}`.slice(0, 100));

      if (queue.current) {
        await ticket.permissionOverwrites.edit(queue.current, {
          SendMessages: false
        });
      }
    }
  } catch (error) {
    console.log('Erro ao fechar ticket:', error.message);
  }

  queue.currentTicketId = null;
  queue.current = null;
}

async function callNext(guild, queue, testerId) {
  if (queue.players.length === 0) {
    queue.current = null;
    queue.currentTicketId = null;
    return null;
  }

  const playerId = queue.players.shift();
  queue.current = playerId;

  try {
    const ticket = await createTicket(guild, playerId, testerId);
    queue.currentTicketId = ticket.id;
    return ticket;
  } catch (error) {
    queue.players.unshift(playerId);
    queue.current = null;
    queue.currentTicketId = null;
    throw error;
  }
}

const commands = [
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Verifica se o bot está online.'),

  new SlashCommandBuilder()
    .setName('queue')
    .setDescription('Cria o painel de fila DimaPot.'),

  new SlashCommandBuilder()
    .setName('requeue')
    .setDescription('Reabre a fila e registra você como tester.'),

  new SlashCommandBuilder()
    .setName('sairlayouttester')
    .setDescription('Remove você da lista de testers do painel.'),

  new SlashCommandBuilder()
    .setName('next')
    .setDescription('Chama o próximo jogador e cria um ticket.'),

  new SlashCommandBuilder()
    .setName('skip')
    .setDescription('Pula o jogador atual e chama o próximo.'),

  new SlashCommandBuilder()
    .setName('result')
    .setDescription('Registra o resultado do teste DimaPot.')
    .addStringOption(option =>
      option
        .setName('tier')
        .setDescription('Tier recebido pelo jogador.')
        .setRequired(true)
        .addChoices(
          { name: 'LT5', value: 'LT5' },
          { name: 'HT5', value: 'HT5' },
          { name: 'LT4', value: 'LT4' },
          { name: 'HT4', value: 'HT4' },
          { name: 'LT3', value: 'LT3' },
          { name: 'HT3', value: 'HT3' },
          { name: 'LT2', value: 'LT2' },
          { name: 'HT2', value: 'HT2' },
          { name: 'LT1', value: 'LT1' },
          { name: 'HT1', value: 'HT1' }
        )
    ),

  new SlashCommandBuilder()
    .setName('cooldown')
    .setDescription('Consulta seu cooldown DimaPot.'),

  new SlashCommandBuilder()
    .setName('setcooldown')
    .setDescription('Altera a duração do cooldown DimaPot.')
    .addIntegerOption(option =>
      option
        .setName('dias')
        .setDescription('Quantidade de dias de cooldown.')
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(365)
    ),

  new SlashCommandBuilder()
    .setName('closequeue')
    .setDescription('Fecha a fila e remove todos os jogadores.'),

  new SlashCommandBuilder()
    .setName('openqueue')
    .setDescription('Reabre a fila DimaPot.')
];

client.once('ready', () => {
  console.log(`OSSP DimaPot online como ${client.user.tag}`);
});

client.on('interactionCreate', async interaction => {
  if (interaction.isButton()) {
    if (!interaction.guildId) return;

    const queue = getQueue(interaction.guildId);

    if (interaction.customId === 'dimapot_join') {
      if (!queue.open) {
        return interaction.reply({
          content: '🔒 A fila DimaPot está fechada.',
          ephemeral: true
        });
      }

      const remaining = getCooldownRemaining(
        interaction.guildId,
        interaction.user.id
      );

      if (remaining > 0) {
        return interaction.reply({
          content:
            `⏳ Você ainda está no cooldown DimaPot!\n` +
            `Tempo restante: **${formatTime(remaining)}**.`,
          ephemeral: true
        });
      }

      if (
        queue.players.includes(interaction.user.id) ||
        queue.current === interaction.user.id
      ) {
        return interaction.reply({
          content: 'Você já está na fila ou sendo atendido!',
          ephemeral: true
        });
      }

      queue.players.push(interaction.user.id);
      await updatePanel(interaction.guild, queue);

      return interaction.reply({
        content: `✅ Você entrou na fila DimaPot! Sua posição é ${queue.players.length}.`,
        ephemeral: true
      });
    }

    if (interaction.customId === 'dimapot_leave') {
      const index = queue.players.indexOf(interaction.user.id);

      if (index === -1) {
        return interaction.reply({
          content: 'Você não está na fila de espera.',
          ephemeral: true
        });
      }

      queue.players.splice(index, 1);
      await updatePanel(interaction.guild, queue);

      return interaction.reply({
        content: 'Você saiu da fila DimaPot.',
        ephemeral: true
      });
    }
  }

  if (!interaction.isChatInputCommand()) return;

  const { commandName } = interaction;

  if (commandName === 'ping') {
    return interaction.reply({
      content: 'Pong! 🏓 OSSP DimaPot está funcionando.',
      ephemeral: true
    });
  }

  if (!interaction.guildId) return;

  const queue = getQueue(interaction.guildId);

  if (commandName === 'cooldown') {
    const remaining = getCooldownRemaining(
      interaction.guildId,
      interaction.user.id
    );

    if (remaining <= 0) {
      return interaction.reply({
        content: '✅ Você não está em cooldown e pode entrar na fila DimaPot!',
        ephemeral: true
      });
    }

    return interaction.reply({
      content:
        `⏳ **Seu cooldown DimaPot está ativo!**\n` +
        `Tempo restante: **${formatTime(remaining)}**.`,
      ephemeral: true
    });
  }

  if (!isAdmin(interaction) && !hasTesterRole(interaction)) {
    return interaction.reply({
      content: 'Você não tem permissão para usar esse comando.',
      ephemeral: true
    });
  }

  if (commandName === 'setcooldown') {
    const days = interaction.options.getInteger('dias');

    cooldownData.cooldownDays = days;
    saveCooldowns();

    return interaction.reply({
      content:
        `✅ Cooldown DimaPot alterado para **${days} dia(s)**.\n` +
        `A alteração também afeta os cooldowns que já estão ativos.`,
      ephemeral: true
    });
  }

  if (commandName === 'queue') {
    if (queue.messageId) {
      return interaction.reply({
        content: 'Já existe um painel de fila registrado.',
        ephemeral: true
      });
    }

    queue.open = true;
    queue.players = [];
    queue.current = null;
    queue.currentTicketId = null;

    const panelChannel = await interaction.guild.channels.fetch(PANEL_CHANNEL_ID);

    if (!panelChannel || !panelChannel.isTextBased() || !panelChannel.messages) {
      return interaction.reply({
        content: '❌ Não encontrei o canal configurado para o painel DimaPot.',
        ephemeral: true
      });
    }

    queue.channelId = panelChannel.id;

    registerTester(queue, interaction.user.id);

    const message = await panelChannel.send(createPanel(queue));
    queue.messageId = message.id;

    return interaction.reply({
      content: `✅ Painel da fila DimaPot criado em <#${PANEL_CHANNEL_ID}>.`,
      ephemeral: true
    });
  }

  if (commandName === 'requeue' || commandName === 'openqueue') {
    if (!queue.messageId) {
      return interaction.reply({
        content: 'Crie primeiro o painel usando /queue.',
        ephemeral: true
      });
    }

    await archiveCurrentTicket(interaction.guild, queue);

    queue.open = true;
    queue.players = [];

    registerTester(queue, interaction.user.id);

    await updatePanel(interaction.guild, queue);

    return interaction.reply({
      content:
        `🟢 Fila DimaPot reaberta!\n` +
        `🛡️ <@${interaction.user.id}> foi registrado na lista de testers.`,
      ephemeral: true
    });
  }

  if (commandName === 'sairlayouttester') {
    const index = queue.testers.indexOf(interaction.user.id);

    if (index === -1) {
      return interaction.reply({
        content: 'Você não está na lista de testers do painel.',
        ephemeral: true
      });
    }

    queue.testers.splice(index, 1);

    await updatePanel(interaction.guild, queue);

    return interaction.reply({
      content: '✅ Você saiu da lista de testers do painel.',
      ephemeral: true
    });
  }

  if (commandName === 'next') {
    if (!queue.open) {
      return interaction.reply({
        content: 'A fila está fechada.',
        ephemeral: true
      });
    }

    if (queue.current) {
      return interaction.reply({
        content: `O jogador atual é <@${queue.current}>. Use /skip para avançar.`,
        ephemeral: true
      });
    }

    if (queue.players.length === 0) {
      return interaction.reply({
        content: 'A fila está vazia.',
        ephemeral: true
      });
    }

    await interaction.deferReply({ ephemeral: true });

    try {
      const ticket = await callNext(
        interaction.guild,
        queue,
        interaction.user.id
      );

      await updatePanel(interaction.guild, queue);

      return interaction.editReply(
        `🎯 Próximo jogador: <@${queue.current}>!\n🎫 Ticket criado: <#${ticket.id}>`
      );
    } catch (error) {
      console.error(error);
      return interaction.editReply(
        `❌ Não consegui criar o ticket: ${error.message}`
      );
    }
  }

  if (commandName === 'result') {
    if (!queue.current) {
      return interaction.reply({
        content: 'Não existe jogador sendo testado.',
        ephemeral: true
      });
    }

    await interaction.deferReply({ ephemeral: true });

    const tier = interaction.options.getString('tier');
    const playerId = queue.current;

    try {
      const member = await interaction.guild.members.fetch(playerId);

      const role = interaction.guild.roles.cache.find(
        r => r.name === tier
      );

      if (!role) {
        return interaction.editReply(
          `❌ Não encontrei o cargo ${tier} no servidor.`
        );
      }

      await member.roles.add(role);

      if (!cooldownData.cooldowns[interaction.guildId]) {
        cooldownData.cooldowns[interaction.guildId] = {};
      }

      cooldownData.cooldowns[interaction.guildId][playerId] =
        Date.now();

      saveCooldowns();

      queue.current = null;
      queue.currentTicketId = null;

      await updatePanel(interaction.guild, queue);

      return interaction.editReply(
        `✅ Resultado registrado!\n` +
        `👤 Jogador: <@${playerId}>\n` +
        `🏆 Tier: **${tier}**\n` +
        `🎖️ Cargo atribuído com sucesso!\n` +
        `⏳ Cooldown iniciado: **${cooldownData.cooldownDays} dia(s)**.\n` +
        `🎫 O ticket continua aberto.`
      );

    } catch (error) {
      console.error(error);

      return interaction.editReply(
        '❌ Não consegui atribuir o cargo. Verifique as permissões e a hierarquia dos cargos do bot.'
      );
    }
  }

  if (commandName === 'skip') {
    if (!queue.current) {
      return interaction.reply({
        content: 'Não há jogador atual para pular.',
        ephemeral: true
      });
    }

    await interaction.deferReply({ ephemeral: true });

    const skipped = queue.current;
    await archiveCurrentTicket(interaction.guild, queue);

    try {
      const ticket = await callNext(
        interaction.guild,
        queue,
        interaction.user.id
      );

      await updatePanel(interaction.guild, queue);

      return interaction.editReply(
        ticket
          ? `⏭️ <@${skipped}> foi pulado. Próximo: <@${queue.current}>!\n🎫 Ticket: <#${ticket.id}>`
          : `⏭️ <@${skipped}> foi pulado. Não há mais jogadores na fila.`
      );
    } catch (error) {
      console.error(error);
      await updatePanel(interaction.guild, queue);

      return interaction.editReply(
        `O jogador anterior foi pulado, mas houve um erro ao criar o próximo ticket: ${error.message}`
      );
    }
  }

  if (commandName === 'closequeue') {
    await archiveCurrentTicket(interaction.guild, queue);

    queue.open = false;
    queue.players = [];

    await updatePanel(interaction.guild, queue);

    return interaction.reply({
      content: '🔒 Fila DimaPot fechada. Todos os jogadores foram removidos.',
      ephemeral: true
    });
  }
});

loadCooldowns();

const rest = new REST({ version: '10' })
  .setToken(process.env.DISCORD_TOKEN);

(async () => {
  try {
    await rest.put(
      Routes.applicationCommands(process.env.CLIENT_ID),
      { body: commands.map(command => command.toJSON()) }
    );

    console.log('Comandos registrados!');
    await client.login(process.env.DISCORD_TOKEN);
  } catch (error) {
    console.error('Erro ao iniciar o bot:', error);
  }
})();
