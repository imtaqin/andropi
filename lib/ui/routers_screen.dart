import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../agent/agent_controller.dart';
import '../agent/endpoints.dart';
import '../agent/models.dart';
import 'i18n.dart';
import 'kit.dart';
import 'theme.dart';

/// Model routers: one model to pick in chat that sends each request to the right real model.
class RoutersScreen extends StatefulWidget {
  const RoutersScreen({super.key, required this.agent});
  final AgentController agent;

  @override
  State<RoutersScreen> createState() => _RoutersScreenState();
}

class _RoutersScreenState extends State<RoutersScreen> {
  List<ModelRouter>? routers;

  AgentController get agent => widget.agent;

  @override
  void initState() {
    super.initState();
    _load();
    agent.refreshProviders().catchError((_) {});
  }

  Future<void> _load() async {
    try {
      final r = await agent.endpoints.routers();
      if (mounted) setState(() => routers = r);
    } catch (e) {
      if (mounted) {
        setState(() => routers = const []);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
      }
    }
  }

  Future<void> _edit([ModelRouter? existing]) async {
    final real = agent.models.where((m) => !m.virtual).toList();
    if (real.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tr('Connect a provider first.'))));
      return;
    }
    final changed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(builder: (_) => RouterEditor(agent: agent, existing: existing)),
    );
    if (changed == true) {
      await _load();
      await agent.refreshProviders().catchError((_) {});
    }
  }

  String _label(ModelRef? r) {
    if (r == null) return '—';
    return agent.models.where((m) => m.key == r.key).firstOrNull?.name ?? r.model;
  }

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final text = Theme.of(context).textTheme;
    final list = routers;
    return Scaffold(
      appBar: AppBar(
        title: Text(tr('Model routers')),
        actions: [IconButton(tooltip: tr('New router'), onPressed: () => _edit(), icon: const Icon(LucideIcons.plus))],
      ),
      body: list == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                SurfaceCard(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          IconTile(icon: LucideIcons.split, color: p.accent),
                          const SizedBox(width: 12),
                          Expanded(child: Text(tr('One model, routed per message'), style: text.titleMedium)),
                        ],
                      ),
                      const SizedBox(height: 10),
                      Text(
                        tr('A router shows up in the model picker like any model. For every request it picks a real one: '
                            'quick questions go to the fast model, real work to the main model, images to one that can see, '
                            'and when a provider fails or hits a limit, the next model in line takes over.'),
                        style: text.bodyMedium?.copyWith(color: p.muted),
                      ),
                    ],
                  ),
                ),
                if (list.isNotEmpty) ...[
                  SectionLabel(tr('Your routers')),
                  SettingsGroup(
                    children: [
                      for (final r in list)
                        SettingsRow(
                          icon: LucideIcons.split,
                          color: p.accent,
                          title: r.name,
                          subtitle: [
                            _label(r.primary),
                            if (r.fast != null && r.smart) '${tr('fast')}: ${_label(r.fast)}',
                            if (r.failover.isNotEmpty) '+${r.failover.length} ${tr('failover')}',
                          ].join(' · '),
                          trailing: agent.model?.provider == 'andropi' && agent.model?.id == r.id
                              ? Icon(LucideIcons.check, size: 18, color: p.accent)
                              : null,
                          onTap: () => _edit(r),
                        ),
                    ],
                  ),
                ],
                const SizedBox(height: 16),
                OutlinedButton.icon(
                  onPressed: () => _edit(),
                  icon: const Icon(LucideIcons.plus, size: 16),
                  label: Text(tr('New router')),
                ),
              ],
            ),
    );
  }
}

class RouterEditor extends StatefulWidget {
  const RouterEditor({super.key, required this.agent, this.existing});
  final AgentController agent;
  final ModelRouter? existing;

  @override
  State<RouterEditor> createState() => _RouterEditorState();
}

class _RouterEditorState extends State<RouterEditor> {
  late final TextEditingController name;
  ModelRef? primary;
  ModelRef? fast;
  ModelRef? vision;
  late List<ModelRef> failover;
  late bool smart;
  bool saving = false;
  String? problem;

  AgentController get agent => widget.agent;
  List<ModelInfo> get real => agent.models.where((m) => !m.virtual).toList();

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    name = TextEditingController(text: e?.name ?? 'Auto');
    primary = e?.primary;
    fast = e?.fast;
    vision = e?.vision;
    failover = [...?e?.failover];
    smart = e?.smart ?? true;
  }

  @override
  void dispose() {
    name.dispose();
    super.dispose();
  }

  ModelInfo? _info(ModelRef? r) => r == null ? null : real.where((m) => m.key == r.key).firstOrNull;

  Future<ModelRef?> _pick(String title, {bool imagesOnly = false, Set<String> exclude = const {}}) async {
    final options = real.where((m) => (!imagesOnly || m.acceptsImages) && !exclude.contains(m.key)).toList();
    return showModalBottomSheet<ModelRef>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheet) => _ModelPicker(title: title, models: options),
    );
  }

  Future<void> _save() async {
    if (primary == null) {
      setState(() => problem = tr('Pick a main model.'));
      return;
    }
    setState(() {
      saving = true;
      problem = null;
    });
    try {
      await agent.endpoints.saveRouter(
        ModelRouter(
          id: widget.existing?.id,
          name: name.text.trim().isEmpty ? 'Auto' : name.text.trim(),
          primary: primary!,
          fast: fast,
          vision: vision,
          failover: failover,
          smart: smart,
        ),
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() => problem = '$e');
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Future<void> _delete() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(tr('Delete router?')),
        content: Text(tr('Chats that use it switch to the model that answered last.')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: Text(tr('Cancel'))),
          TextButton(onPressed: () => Navigator.pop(context, true), child: Text(tr('Delete'))),
        ],
      ),
    );
    if (ok != true) return;
    await agent.endpoints.deleteRouter(widget.existing!.id!);
    if (mounted) Navigator.pop(context, true);
  }

  Widget _slot({
    required String title,
    required String hint,
    required ModelRef? value,
    required VoidCallback onPick,
    VoidCallback? onClear,
    IconData icon = LucideIcons.cpu,
  }) {
    final p = context.palette;
    final info = _info(value);
    return SettingsRow(
      leading: value == null ? IconTile(icon: icon, color: p.muted) : BrandTile(id: value.provider),
      title: title,
      subtitle: value == null ? hint : (info?.name ?? value.model),
      trailing: value != null && onClear != null
          ? IconButton(onPressed: onClear, icon: Icon(LucideIcons.x, size: 16, color: p.muted))
          : null,
      onTap: onPick,
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final text = Theme.of(context).textTheme;
    final mainSees = _info(primary)?.acceptsImages ?? false;
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.existing == null ? tr('New router') : widget.existing!.name),
        actions: [
          if (widget.existing != null)
            IconButton(tooltip: tr('Delete'), onPressed: _delete, icon: const Icon(LucideIcons.trash2, size: 20)),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 120),
        children: [
          TextField(
            controller: name,
            decoration: InputDecoration(labelText: tr('Name'), hintText: 'Auto'),
          ),
          SectionLabel(tr('Models')),
          SettingsGroup(
            children: [
              _slot(
                title: tr('Main model'),
                hint: tr('Does the real work'),
                value: primary,
                icon: LucideIcons.brain,
                onPick: () async {
                  final r = await _pick(tr('Main model'));
                  if (r != null) setState(() => primary = r);
                },
              ),
              _slot(
                title: tr('Fast model'),
                hint: tr('Optional. Quick questions and summaries'),
                value: fast,
                icon: LucideIcons.zap,
                onPick: () async {
                  final r = await _pick(tr('Fast model'));
                  if (r != null) setState(() => fast = r);
                },
                onClear: () => setState(() => fast = null),
              ),
              _slot(
                title: tr('Vision model'),
                hint: mainSees ? tr('Not needed: the main model reads images') : tr('Optional. Messages with images'),
                value: vision,
                icon: LucideIcons.image,
                onPick: () async {
                  final r = await _pick(tr('Vision model'), imagesOnly: true);
                  if (r != null) setState(() => vision = r);
                },
                onClear: () => setState(() => vision = null),
              ),
            ],
          ),
          const SizedBox(height: 10),
          SettingsGroup(
            children: [
              SettingsRow(
                icon: LucideIcons.sparkles,
                color: const Color(0xFF8B5CF6),
                title: tr('Smart routing'),
                subtitle: fast == null
                    ? tr('Pick a fast model to use this')
                    : tr('Short, simple messages go to the fast model'),
                trailing: Switch(value: smart && fast != null, onChanged: fast == null ? null : (v) => setState(() => smart = v)),
              ),
            ],
          ),
          SectionLabel(
            tr('Failover'),
            trailing: TextButton.icon(
              onPressed: () async {
                final r = await _pick(tr('Failover model'), exclude: {?primary?.key, ...failover.map((f) => f.key)});
                if (r != null) setState(() => failover.add(r));
              },
              icon: const Icon(LucideIcons.plus, size: 14),
              label: Text(tr('Add')),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 0, 4, 10),
            child: Text(
              tr('When a request fails (limit, quota, outage), pi retries it on the next model here. '
                  'A conversation that outgrows a model moves to one with a bigger context window.'),
              style: text.bodySmall,
            ),
          ),
          if (failover.isNotEmpty)
            SettingsGroup(
              children: [
                for (var i = 0; i < failover.length; i++)
                  SettingsRow(
                    leading: BrandTile(id: failover[i].provider),
                    title: '${i + 1}. ${_info(failover[i])?.name ?? failover[i].model}',
                    subtitle: failover[i].provider,
                    trailing: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        if (i > 0)
                          IconButton(
                            onPressed: () => setState(() => failover.insert(i - 1, failover.removeAt(i))),
                            icon: Icon(LucideIcons.arrowUp, size: 16, color: p.muted),
                          ),
                        IconButton(
                          onPressed: () => setState(() => failover.removeAt(i)),
                          icon: Icon(LucideIcons.x, size: 16, color: p.muted),
                        ),
                      ],
                    ),
                  ),
              ],
            ),
          if (problem != null) ...[
            const SizedBox(height: 14),
            Text(problem!, style: text.bodySmall?.copyWith(color: p.danger)),
          ],
        ],
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 12),
          child: PrimaryButton(label: tr('Save router'), icon: LucideIcons.check, busy: saving, onPressed: saving ? null : _save),
        ),
      ),
    );
  }
}

class _ModelPicker extends StatefulWidget {
  const _ModelPicker({required this.title, required this.models});
  final String title;
  final List<ModelInfo> models;

  @override
  State<_ModelPicker> createState() => _ModelPickerState();
}

class _ModelPickerState extends State<_ModelPicker> {
  String q = '';

  @override
  Widget build(BuildContext context) {
    final text = Theme.of(context).textTheme;
    final list = widget.models
        .where((m) => q.isEmpty || m.name.toLowerCase().contains(q) || m.key.toLowerCase().contains(q))
        .toList();
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.75,
      maxChildSize: 0.95,
      builder: (context, scroll) => Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 10),
            child: Align(alignment: Alignment.centerLeft, child: Text(widget.title, style: text.titleLarge)),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
            child: TextField(
              onChanged: (v) => setState(() => q = v.toLowerCase()),
              decoration: InputDecoration(hintText: tr('Search models'), prefixIcon: const Icon(LucideIcons.search, size: 18)),
            ),
          ),
          Expanded(
            child: list.isEmpty
                ? Center(child: Text(tr('No matching models'), style: text.bodyMedium))
                : ListView.builder(
                    controller: scroll,
                    itemCount: list.length,
                    itemBuilder: (context, i) {
                      final m = list[i];
                      return ListTile(
                        leading: BrandTile(id: m.provider, size: 32),
                        title: Text(m.name),
                        subtitle: Text(m.provider, style: text.bodySmall),
                        onTap: () => Navigator.pop(context, ModelRef(m.provider, m.id)),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}
