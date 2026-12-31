# Term Connect : ouvre ce terminal dans tmux, pour le partager avec le téléphone.
# Chargé par la ligne que « termconnect setup » ajoute à la fin de ~/.bashrc.
# Règle : au moindre doute ou à la moindre erreur, le terminal normal reste ouvert.
# Les « \ » évitent les alias de l'utilisateur.

_termconnect() {
  local tty reglages=/usr/share/termconnect/tmux.conf
  [[ $- == *i* && -t 0 && -t 1 && -z ${BASH_EXECUTION_STRING-} && -r $reglages ]] || return 0
  tty=$(\command tty) || return 0

  # Déjà dans un terminal de Term Connect. Sans TMUX, un tmux personnel peut être lancé ici comme avant.
  if [[ ${TMUX-} == */termconnect,* ]]; then
    \builtin unset TMUX TMUX_PANE
    \builtin export TERMCONNECT_TTY=$tty
    return 0
  fi

  # TERMCONNECT_TTY : un « bash » tapé dans un terminal déjà traité n'en ouvre pas un autre.
  [[ -z ${TMUX-}${STY-}${SSH_CONNECTION-}${SSH_TTY-} ]] || return 0
  [[ ${TERM_PROGRAM-} != vscode && ${TERM-dumb} != dumb && ${TERMCONNECT_TTY-} != "$tty" ]] || return 0
  \builtin export TERMCONNECT_TTY=$tty

  local id code debut ancien
  # TMUX_TMPDIR changerait le chemin de la socket : le téléphone ne trouverait plus ce terminal.
  local tmux=(env -u TMUX_TMPDIR tmux -u -L termconnect -f "$reglages")
  # Pas « id=$(…) » : un tmux figé garde la sortie ouverte, et le shell attendrait sans fin.
  \builtin read -r -t 6 id < <(\command timeout --foreground -k 1 5 "${tmux[@]}" new-session -d -x - -y - -c "$PWD" -P -F '#{session_id}' -- "$BASH" -i) && [[ $id == '$'* ]] || {
    \builtin echo "Term Connect : ce terminal n'est pas partagé." >&2
    return 0
  }

  # Fenêtre fermée : le terminal est fermé aussi sur le téléphone.
  ancien=$(\builtin trap -p HUP)
  \builtin trap '\command "${tmux[@]}" kill-session -t "$id" 2>/dev/null; \builtin exit 129' HUP
  debut=$EPOCHSECONDS
  \command "${tmux[@]}" attach-session -E -t "$id"
  code=$?
  \builtin eval "\\builtin ${ancien:-trap - HUP}"

  if \command "${tmux[@]}" has-session -t "$id" 2>/dev/null; then
    # Détaché avec Ctrl-b d : il reste vivant. Jamais affiché : rien à garder.
    if ((code != 0 && EPOCHSECONDS - debut < 2)); then
      \command "${tmux[@]}" kill-session -t "$id" 2>/dev/null
      \builtin echo "Term Connect : ce terminal n'est pas partagé." >&2
    fi
  elif ((code == 0 && EPOCHSECONDS - debut >= 2)); then
    # Fermé avec « exit » : la fenêtre se ferme aussi. Avant 2 secondes, c'est peut-être une panne.
    \builtin exit 0
  fi
  return 0
}
_termconnect
\builtin unset -f _termconnect
