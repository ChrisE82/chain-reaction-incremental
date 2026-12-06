"""Tap policy: a small set transformer over the balls (slot order does not matter).

Action = one choice among
  0..4   wait 1, 2, 4, 8, 16 decision steps
  5      refresh the board
  6+j    tap aimed at ball j, plus a continuous 2-d offset (in tap radii) from that ball
Taps aimed at a ball let the policy point at the board instead of learning raw coordinates;
the offset lets it tap between balls or lead a moving ball.
"""
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from envpool import GLOBAL_FEATURES, BALL_FEATURES, MAX_BALLS

WAITS = [1, 2, 4, 8, 16]
N_FIXED = len(WAITS) + 1           # waits + refresh
N_ACT = N_FIXED + MAX_BALLS
OFF_MAX = 2.0                      # offset limit, tap radii


# Raw observation layout comes from envpool (tapenv.js). A policy may use a prefix of it:
# tap-v2 and tap-run were trained on 16 globals x 20 ball features, tap-v3 on 17 x 24.
# Features are only ever appended, so an older policy reads the same numbers it trained on.
OLD_LAYOUT = (16, 20)


def split_obs(obs, layout=(GLOBAL_FEATURES, BALL_FEATURES)):
    gl, bl = layout
    g = obs[:, :gl]
    b = obs[:, GLOBAL_FEATURES:].reshape(-1, MAX_BALLS, BALL_FEATURES)[..., :bl]
    return g, b


def make_policy(cfg):
    return TapPolicy(d=cfg["d"], layers=cfg["layers"], layout=tuple(cfg.get("obs_layout", OLD_LAYOUT)))


def action_mask(g, b):
    used = b[..., 0] > 0.5
    can_tap = (g[:, 5] > 0.5).unsqueeze(1)
    can_ref = g[:, 6] > 0.5
    m = torch.ones(g.shape[0], N_ACT, dtype=torch.bool, device=g.device)
    m[:, len(WAITS)] = can_ref
    m[:, N_FIXED:] = used & can_tap
    # patience used up: no more waiting while a tap is possible
    m[:, :len(WAITS)] &= ~((g[:, 15] >= 1) & (g[:, 5] > 0.5)).unsqueeze(1)
    return m


class TapPolicy(nn.Module):
    def __init__(self, d=128, layers=2, heads=4, layout=(GLOBAL_FEATURES, BALL_FEATURES)):
        super().__init__()
        self.layout = tuple(layout)
        gdim = self.layout[0] + 1      # + ball count
        self.ball_in = nn.Sequential(nn.Linear(self.layout[1], d), nn.GELU(), nn.Linear(d, d))
        self.glob_in = nn.Sequential(nn.Linear(gdim, d), nn.GELU(), nn.Linear(d, d))
        enc = nn.TransformerEncoderLayer(d, heads, 2 * d, dropout=0.0, batch_first=True, norm_first=True, activation="gelu")
        self.enc = nn.TransformerEncoder(enc, layers, enable_nested_tensor=False)
        self.norm = nn.LayerNorm(d)
        self.trunk = nn.Sequential(nn.Linear(2 * d + gdim, 2 * d), nn.GELU(), nn.Linear(2 * d, d), nn.GELU())
        self.fixed_head = nn.Linear(d, N_FIXED)
        self.value_head = nn.Linear(d, 1)
        self.ball_head = nn.Linear(d, 1 + 2)       # tap logit, offset mean (x, y)
        self.off_logstd = nn.Parameter(torch.full((2,), -1.0))

    def forward(self, obs):
        g, b = split_obs(obs, self.layout)
        used = b[..., 0] > 0.5
        cnt = used.float().sum(1, keepdim=True) / MAX_BALLS
        gg = torch.cat([g, cnt], 1)
        x = self.ball_in(b) + self.glob_in(gg).unsqueeze(1)
        pad = ~used
        pad_safe = pad.clone()
        pad_safe[:, 0] &= used.any(1)               # an all-empty row would give NaN attention
        x = self.norm(self.enc(x, src_key_padding_mask=pad_safe))
        u = used.unsqueeze(-1).float()
        mean = (x * u).sum(1) / u.sum(1).clamp(min=1)
        mx = x.masked_fill(~used.unsqueeze(-1), -1e4).max(1).values * used.any(1, keepdim=True)
        h = self.trunk(torch.cat([mean, mx, gg], 1))
        bh = self.ball_head(x)
        logits = torch.cat([self.fixed_head(h), bh[..., 0]], 1)
        logits = logits.masked_fill(~action_mask(g, b), -1e9)
        off_mu = torch.tanh(bh[..., 1:]) * OFF_MAX     # [B, 64, 2]
        return logits, off_mu, self.value_head(h).squeeze(-1)

    def dist(self, obs):
        logits, off_mu, v = self(obs)
        return torch.distributions.Categorical(logits=logits), off_mu, v

    def act(self, obs, greedy=False):
        cat, off_mu, v = self.dist(obs)
        a = cat.probs.argmax(1) if greedy else cat.sample()
        j = (a - N_FIXED).clamp(min=0)
        mu = off_mu[torch.arange(obs.shape[0], device=obs.device), j]
        std = self.off_logstd.exp().expand_as(mu)
        off = mu if greedy else mu + std * torch.randn_like(mu)
        logp = cat.log_prob(a) + self._off_logp(off, mu, std) * (a >= N_FIXED)
        return a, off, logp, v

    def _off_logp(self, off, mu, std):
        return (-0.5 * ((off - mu) / std) ** 2 - std.log() - 0.9189385332).sum(-1)

    def evaluate(self, obs, a, off):
        cat, off_mu, v = self.dist(obs)
        j = (a - N_FIXED).clamp(min=0)
        mu = off_mu[torch.arange(obs.shape[0], device=obs.device), j]
        std = self.off_logstd.exp().expand_as(mu)
        is_tap = (a >= N_FIXED).float()
        logp = cat.log_prob(a) + self._off_logp(off, mu, std) * is_tap
        ent = cat.entropy() + (std.log().sum(-1) + 2.8378771) * is_tap
        return logp, ent, v


def to_env_actions(obs_np, a_np, off_np):
    """Turn policy actions into [kind, x, y, k] rows for the env servers."""
    n = obs_np.shape[0]
    out = np.zeros((n, 4), np.float32)
    g = obs_np[:, :GLOBAL_FEATURES]
    b = obs_np[:, GLOBAL_FEATURES:].reshape(n, MAX_BALLS, BALL_FEATURES)
    a = a_np.astype(np.int64)
    wait = a < len(WAITS)
    out[wait, 0] = 0
    out[wait, 3] = np.array(WAITS)[a[wait]]
    ref = a == len(WAITS)
    out[ref, 0] = 2
    tap = a >= N_FIXED
    idx = np.nonzero(tap)[0]
    j = a[idx] - N_FIXED
    r_w = g[idx, 11]
    w_over_h = (g[idx, 9] * 267) / np.maximum(1e-6, g[idx, 10] * 150)
    out[idx, 0] = 1
    out[idx, 1] = np.clip(b[idx, j, 1] + off_np[idx, 0] * r_w, 0, 1)
    out[idx, 2] = np.clip(b[idx, j, 2] + off_np[idx, 1] * r_w * w_over_h, 0, 1)
    out[idx, 3] = 1
    return out
