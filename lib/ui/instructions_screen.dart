import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../agent/agent_controller.dart';
import 'i18n.dart';
import 'theme.dart';

/// Custom instructions: rules pi follows in every chat, in every project.
class InstructionsScreen extends StatefulWidget {
  const InstructionsScreen({super.key, required this.agent});
  final AgentController agent;

  @override
  State<InstructionsScreen> createState() => _InstructionsScreenState();
}

class _InstructionsScreenState extends State<InstructionsScreen> {
  final controller = TextEditingController();
  String saved = '';
  bool loading = true;
  bool saving = false;

  static const examples = [
    'Reply in Bahasa Indonesia, keep code and commit messages in English.',
    'Use TypeScript and pnpm for new web projects.',
    'Ask before installing new dependencies.',
    'Keep answers short. Show the command, then explain in one line.',
  ];

  @override
  void initState() {
    super.initState();
    widget.agent.endpoints.instructions().then((t) {
      if (!mounted) return;
      setState(() {
        saved = t;
        controller.text = t;
        loading = false;
      });
    }, onError: (_) {
      if (mounted) setState(() => loading = false);
    });
  }

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    setState(() => saving = true);
    try {
      await widget.agent.endpoints.setInstructions(controller.text.trim());
      saved = controller.text.trim();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tr('Saved. pi follows them from the next message.'))));
        Navigator.pop(context);
      }
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  void _append(String line) {
    final t = controller.text.trimRight();
    controller.text = t.isEmpty ? '- $line' : '$t\n- $line';
    controller.selection = TextSelection.collapsed(offset: controller.text.length);
    setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final text = Theme.of(context).textTheme;
    final dirty = controller.text.trim() != saved;
    return Scaffold(
      appBar: AppBar(
        title: Text(tr('Custom instructions')),
        actions: [
          TextButton(onPressed: dirty && !saving ? _save : null, child: Text(tr('Save'))),
          const SizedBox(width: 6),
        ],
      ),
      body: loading
          ? const Center(child: CircularProgressIndicator())
          : ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                Text(
                  tr('pi reads these in every chat, in every project. For rules that only apply to one folder, use Project memory instead.'),
                  style: text.bodyMedium?.copyWith(color: p.muted),
                ),
                const SizedBox(height: 14),
                TextField(
                  controller: controller,
                  minLines: 10,
                  maxLines: 24,
                  onChanged: (_) => setState(() {}),
                  style: const TextStyle(fontFamily: mono, fontSize: 13.5, height: 1.5),
                  decoration: InputDecoration(hintText: tr('- Reply in Bahasa Indonesia\n- Prefer small commits')),
                ),
                const SizedBox(height: 18),
                Text(tr('Ideas'), style: text.titleSmall),
                const SizedBox(height: 4),
                for (final e in examples)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    dense: true,
                    leading: Icon(LucideIcons.plus, size: 16, color: p.accent),
                    title: Text(tr(e), style: text.bodyMedium),
                    onTap: () => _append(tr(e)),
                  ),
              ],
            ),
    );
  }
}
