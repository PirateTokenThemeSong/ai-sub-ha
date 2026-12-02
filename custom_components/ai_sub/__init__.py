"""Set up the AI Sub Home Assistant integration."""

from __future__ import annotations

import logging
from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryError
from homeassistant.loader import async_get_integration

from .api import ProviderError
from .const import DOMAIN
from .coordinator import AiSubCoordinator

_LOGGER = logging.getLogger(__name__)

PLATFORMS: list[Platform] = [Platform.SENSOR, Platform.BINARY_SENSOR]

# The chart card is plain ES module, served straight from the integration so
# that the dashboard never depends on a manually installed HACS resource.
CARD_URL = "/ai_sub/frontend/ai-sub-chart.js"
CARD_FILE = Path(__file__).parent / "frontend" / "ai-sub-chart.js"


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    """Serve the chart card once per Home Assistant instance.

    The card is a plain ES module served straight from the integration, so a
    dashboard never depends on a manually installed HACS resource.  Frontend
    and HTTP are always up before a config entry loads on a real instance; a
    bare test harness sets up neither, so registration is skipped there.
    """
    if "frontend" not in hass.config.components or "http" not in hass.config.components:
        _LOGGER.debug("Frontend is not set up; the AI Sub chart card is skipped")
        return True
    integration = await async_get_integration(hass, DOMAIN)
    version = str(integration.version) if integration.version else "0"
    await hass.http.async_register_static_paths(
        [StaticPathConfig(CARD_URL, str(CARD_FILE), False)]
    )
    add_extra_js_url(hass, f"{CARD_URL}?v={version}")
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up AI Sub from a config entry."""
    try:
        coordinator = AiSubCoordinator(hass, entry)
    except ProviderError as err:
        raise ConfigEntryError(str(err)) from err
    await coordinator.async_config_entry_first_refresh()

    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(_async_reload_entry))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload an AI Sub config entry."""
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        hass.data.get(DOMAIN, {}).pop(entry.entry_id, None)
    return unloaded


async def _async_reload_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Reload the entry after options change."""
    await hass.config_entries.async_reload(entry.entry_id)
